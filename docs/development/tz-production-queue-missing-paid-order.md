# ТЗ: оплаченный заказ не виден в «🏭 Производство»

Дата: 17.11.2026 · Ветка-основа: `main`

## 0. Симптом

1. Клиент оформил заказ, администратор подтвердил оплату (полная оплата).
2. Клиент получил «✅ Оплата подтверждена. Заказ передан в подготовку производства.»
3. У администратора в «🏭 Производство» — «Очередь пуста». Заказа нигде нет.
4. Профиль плоттера загружен и верифицирован (`VERIFIED`).

## 1. Цепочка и где она рвётся

```text
PaymentReviewService.confirm        → Order PAID, outbox payment.confirmed.v1
                                     → PaymentJob → клиенту «передан в подготовку производства»  (не зависит от шагов ниже!)
ProductionOutboxWorker              → ensureInitialForPaidOrder → ProductionJob QUEUED, Order QUEUED
                                     → outbox production.job-queued.v1
handleJobQueued                      → автокомпиляция → compilation.completed.v1
handleCompilationCompleted           → (PRODUCTION_AUTO_NC_ENABLED) ProductionCompilerService.generate
                                       QUEUED → COMPILING → READY_TO_PRINT   или   → FAILED
ProductionQueueService.list          → показывает ТОЛЬКО QUEUED | COMPILING | READY_TO_PRINT
```

| #   | Где                                                                      | Что происходит                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A   | `production-compiler.service.ts:~600` + `production-queue.service.ts:60` | **Наиболее вероятная причина.** Пока профиля не было, автогенерация NC пропускалась (`SKIPPED`), задание оставалось `QUEUED` и было видно. Теперь профиль `VERIFIED` → `generate` реально вызывается. Любая ошибка (`WORKSPACE_OUT_OF_BOUNDS`, `Unsupported media placement`, `Media placement does not match page size`, ошибка шрифта…) переводит задание в **`FAILED`**, а `list()` `FAILED` не показывает. Заказ при этом остаётся `QUEUED`, клиенту ничего не сообщается. Кнопка `retryFailedGeneration` есть, но до задания не добраться. |
| B   | `production-outbox.worker.ts` / `ensureInitialForPaidOrder`              | Задание не создано вовсе: `payment.confirmed.v1` исчерпал 10 попыток (`lastErrorCode`), `PRODUCTION_WORKER_ENABLED=false` в окружении, либо заказ не в `PAID` (`WAITING_FOR_HANDWRITING`, `paymentHold = true`). `reconcileOne` подхватывает только `PAID` без hold.                                                                                                                                                                                                                                                                            |
| C   | `telegram.transport.ts:~1366`                                            | Сообщение клиенту отправляется по факту `PaymentAttempt CONFIRMED` и смотрит только на `productionHoldReason`. Оно не проверяет ни полную оплату (`fullyPaid`), ни создание `ProductionJob`. Поэтому клиент видит «передан в производство» даже когда А или B.                                                                                                                                                                                                                                                                                  |
| D   | `bot.service.ts` `showProductionQueue`                                   | Нет раздела для заданий, требующих внимания (`FAILED`, `QUEUED` с `failureCode`), и нет списка «оплачено, но задания нет». Администратор видит «Очередь пуста» без причины.                                                                                                                                                                                                                                                                                                                                                                     |
| E   | `production-outbox.worker.ts` `notifyAdmin`                              | Уведомление об ошибке автогенерации NC (`PRODUCTION_COMPILATION_READY` с `autoNc: FAILED`) уходит только первому админу по `createdAt`. Если он не тот, кто смотрит бота, сигнал потерян.                                                                                                                                                                                                                                                                                                                                                       |

## 2. Что сделать

### 2.1 Диагностика на проде (до правок, результат приложить к PR)

```sql
-- заказ и его задания
SELECT o.public_id, o.status, o.payment_hold, o.production_hold_reason,
       j.id AS job_id, j.status AS job_status, j.failure_code, j.failure_reason,
       j.compilation_id, j.plotter_profile_id
FROM orders o LEFT JOIN production_jobs j ON j.order_id = o.id
WHERE o.public_id = '<номер заказа>';

-- застрявшие события производства
SELECT event_type, attempts, last_error_code, processed_at, available_at, payload
FROM outbox_messages
WHERE event_type IN ('payment.confirmed.v1','production.job-queued.v1','compilation.completed.v1')
  AND processed_at IS NULL;

-- компиляции заказа
SELECT id, status, created_at FROM compilations WHERE order_id = '<order id>';
```

Ожидаемо (гипотеза A): `job_status = FAILED`, `failure_code` заполнен. Иначе — по п. B.
Проверить `PRODUCTION_WORKER_ENABLED`, `PRODUCTION_AUTO_NC_ENABLED` и логи `PRODUCTION_OUTBOX_FAILED` в Railway.

### 2.2 Экран «🏭 Производство» показывает всё, что требует действия

`ProductionQueueService` → добавить `listAttention()`; `showProductionQueue` выводит три блока:

1. **Очередь** — как сейчас (`QUEUED | COMPILING | READY_TO_PRINT`, без hold), сортировка не меняется.
2. **⚠️ Требуют внимания** — `FAILED` (обязательные, по которым не создан reprint) и `QUEUED` с `failureCode`. В строке: номер заказа, статус, `failureCode`, короткое человеческое пояснение.
3. **⏳ Оплачены, но не в производстве** — заказы `PAID` без задания `INITIAL`, а также `WAITING_FOR_HANDWRITING` (с пометкой «ждёт шрифт»).

Пустое состояние «Очередь пуста» — только если пусты все три блока.

Счётчики `FAILED` не участвуют в сортировке очереди и в `compareQueueCandidates`.

### 2.3 Карточка задания `FAILED`

В `showProductionJob` для `FAILED` без запущенных runs:

- показать `failureCode` + понятный текст (таблица соответствий в `production-errors.ts`: `WORKSPACE_OUT_OF_BOUNDS` → «Текст выходит за рабочее поле плоттера — проверьте поля/размещение листа в профиле», `Unsupported media placement` → «В профиле нет проверенного размещения для носителя <код>», и т. д.);
- кнопка «🔁 Повторить генерацию NC» → `ProductionApplicationService.retryFailedGeneration` (FAILED → QUEUED), затем повторная генерация с выбором профиля;
- для заказа из блока 3 — кнопка «▶️ Поставить в производство» → `ensureInitialForPaidOrder`, ошибку показывать с кодом.

### 2.4 Ошибка автогенерации NC не уводит задание из очереди молча

В `handleCompilationCompleted` при `autoNc = FAILED`:

- задание переходит в `FAILED` с `failureCode`/`failureReason` (как сейчас) — и благодаря 2.2 остаётся видимым;
- уведомление админу: «⚠️ Заказ <номер>: NC не создан — <пояснение>» с кнопкой на карточку задания.

Уведомления производства (`notifyAdmin`) отправлять **всем** активным админам, а не первому по дате (idempotencyKey — с `userId`).

### 2.5 Честное сообщение клиенту

`telegram.transport.ts` (уведомление о `PaymentAttempt CONFIRMED`):

- если заказ ещё не полностью оплачен (`paymentHold = true` / статус `AWAITING_PAYMENT`) — «Платёж зачтён, осталось доплатить …», без слов о производстве;
- `WAITING_FOR_HANDWRITING` — как сейчас;
- иначе — «✅ Оплата подтверждена. Заказ принят, готовим к производству.» (без обещания, что задание уже создано).

Отдельное сообщение «принят в работу» при `ProductionJob → QUEUED` не добавлять в рамках этой задачи.

### 2.6 Исправить исходную причину по данным из 2.1

Если `failure_code` указывает на профиль/размещение (`WORKSPACE_OUT_OF_BOUNDS`, media placement, размеры страницы) — исправить данные профиля или код размещения (связано с `fix/plotter-clipped-sheet`: лист, свисающий за край рабочего поля) и повторить генерацию через 2.3. Если задание не было создано (B) — снять блокировку outbox (`retry` из админ-раздела операций) и убедиться, что `reconcileOne` подхватил заказ.

## 3. Критерии приёмки

1. Оплаченный заказ появляется в «🏭 Производство» не позже чем через ~10 с после подтверждения оплаты — в «Очереди» или в «Требуют внимания» / «Оплачены, но не в производстве». Сценария «оплачен, а в разделе пусто» нет.
2. Задание с ошибкой генерации NC видно с кодом и понятной причиной; «Повторить генерацию» возвращает его в очередь и, при исправленном профиле, доводит до `READY_TO_PRINT`.
3. При ошибке автогенерации NC все админы получают уведомление с кнопкой на задание.
4. Клиент не получает «передан в производство», пока заказ не полностью оплачен.
5. Конкретный заказ из инцидента доведён до `READY_TO_PRINT` (или его причина задокументирована).

## 4. Тесты

- `production-queue.service.spec.ts`: `listAttention` возвращает `FAILED` и `QUEUED` с `failureCode`; `list` по-прежнему их не сортирует.
- `production-outbox.automation.spec.ts`: VERIFIED-профиль + ошибка `generate` → задание `FAILED`, уведомление всем админам, задание в `listAttention`.
- Бот: экран «Производство» при только `FAILED`-задании не пишет «Очередь пуста»; кнопка повтора вызывает `retryFailedGeneration`.
- `telegram.transport.payment-notifications.spec.ts`: частичная оплата → нет текста про производство.
- Регрессия: `PAID` без задания попадает в блок «Оплачены, но не в производстве» и подхватывается `reconcileOne`.

## 5. Вне рамок

Изменение алгоритма сортировки очереди, автоматический запуск печати, новые статусы заказа.
