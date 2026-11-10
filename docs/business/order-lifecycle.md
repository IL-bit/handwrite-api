# Жизненный цикл заказа

## Состояния

```text
CREATED
  -> CONFIGURING
  -> AWAITING_PAYMENT
  -> PAID
  -> QUEUED
  -> IN_PRODUCTION
  -> READY
  -> COMPLETED

Из разрешённых состояний возможны CANCELLED и EXPIRED.
```

Состояния `CONFIGURING` и `QUEUED` рекомендуются сверх первоначального списка: без них `CREATED` и `PAID` смешивают разные процессы. `EXPIRED` означает, что initial invoice истёк и заказ закрыт; запись и аудит не удаляются.

## Основной сценарий

На этапе 4 разрешены `CREATED -> CONFIGURING`, повторная настройка, принятие актуального quote `CONFIGURING -> AWAITING_PAYMENT` и отмена до оплаты. `AWAITING_PAYMENT` означает только наличие `Invoice(DRAFT)`: реквизиты ещё не выданы и платёжный таймер не запущен. Изменение параметров возвращает заказ в `CONFIGURING`, supersede-ит quote и отменяет draft invoice.

1. Telegram user регистрируется/обновляет профиль; создаётся `Order(CREATED)`.
2. Пользователь задаёт желаемый срок, срочность и носитель; заказ `CONFIGURING`.
3. Source DOCX проходит size/signature/MIME проверку и сохраняется временно.
4. Асинхронный analysis определяет page count, layout, категории и рисунки. Ошибка оставляет заказ редактируемым и сообщает безопасную причину.
5. Для A3 сохраняется явное согласие; при нужде требуется admin approval.
6. Pricing создаёт quote. Пользователь подтверждает состав.
7. `Invoice(DRAFT)` фиксирует snapshot; заказ `AWAITING_PAYMENT`. Выпуск платёжного invoice относится к этапу 5.
8. После атомарного подтверждения полной оплаты всех обязательных счетов заказ `PAID`.
9. Создаются compilation/production jobs; после готовности входов заказ `QUEUED`.
10. Фактический запуск первого production job переводит заказ в `IN_PRODUCTION`.
11. Все обязательные production jobs завершены — `READY`; начинается согласование выдачи.
12. Администратор фиксирует передачу, клиент подтверждает получение — `COMPLETED`.

## Доплата

Если после основной оплаты выявлена согласованная доплата, создаётся `Invoice(SURCHARGE)`. Производственный job блокируется флагом `paymentHold`, пока счёт не оплачен. Уже оплаченный initial invoice не редактируется и не заменяется.

## Переходы и конкуренция

Каждый переход проверяет текущее состояние, владельца/роль и prerequisites. Для гонок используется транзакция и optimistic version или условный update. Повторный callback возвращает уже достигнутый результат без второго платежа/job/event.

## История

`OrderEvent` хранит бизнес-аудит, а не копию технических логов. В metadata допускаются ID сущностей и безопасные изменения; содержимое DOCX, токены, реквизиты и полный текст чека не сохраняются.

## Реализация production переходов

`payment.confirmed.v1` создаёт initial job только для `PAID` без hold и переводит заказ в `QUEUED`. Полный operator checklist и старт единственного active run дают `IN_PRODUCTION`. Только completed operations и все mandatory jobs в `FINISHED` дают `READY`. Compile failure не отменяет заказ; reprint всегда является новым job и сохраняет предыдущую историю.

## Реализация archive/delivery переходов

`READY` запускает независимые durable flows архива и финальной выдачи. Создание ZIP или принятие proposal не меняют статус заказа. Admin handover фиксирует физическую передачу; при versioned policy `ADMIN_AND_CLIENT` только последующее подтверждение владельца заказа атомарно создаёт `ORDER_COMPLETED` и переводит `READY -> COMPLETED`. Повторные callbacks не создают второе событие.

Для `CLIENT_NOTEBOOK` initial production job создаётся с явным media hold. Отдельная intake Delivery снимает hold один раз; финальная Delivery не заменяет историю предварительной передачи носителя.

## Ограничения этапа 5

Пока invoice остаётся `DRAFT`, заказ можно вернуть к конфигурации: quote supersede-ится, draft отменяется. После `ISSUED` изменение заказа запрещено, чтобы не расходились входные данные и immutable snapshot; смена payment method выполняется replacement invoice. Для surcharge заказ остаётся `PAID` с `paymentHold=true`; hold снимается только после оплаты всех pricing adjustments. Production consumer игнорирует payment events, пока этот hold не снят.
