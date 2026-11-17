# События и фоновые задачи

## Правило выбора механизма

- Внутри одной бизнес-операции используется обычный вызов сервиса и транзакция.
- Некритическое локальное уведомление может использовать in-process event.
- Любой эффект, который нельзя потерять при рестарте (Telegram-сообщение, удаление файла, истечение счёта, сборка архива), создаётся как durable job/outbox message в той же транзакции.

## События

Имена отражают уже произошедший факт. В текущем runtime durable outbox используется только там, где есть конкретный consumer: `payment.confirmed.v1`, `order.production-hold-released.v1`, `production.job-queued.v1`, `compilation.completed.v1`, `delivery.notebook-intake-required.v1`, `delivery.ready.v1`, `delivery.notification-requested.v1`, `invoice.expired.v1` и `delivery.confirmed.v1`.

Контракт содержит `eventId`, `type`, `version`, `occurredAt`, `aggregateId`, `correlationId`, `causationId` и минимальный payload. Персональные данные, содержимое документов и секреты в payload не помещаются.

## Обработка

Worker выбирает задания через PostgreSQL locking (`FOR UPDATE SKIP LOCKED` или проверенную библиотеку), устанавливает lease, выполняет ограниченные retries с backoff и переводит исчерпанные задания в `FAILED`. Повторный запуск безопасен благодаря idempotency key и условным переходам состояния.

Первая реализация может объединять `Job` и outbox-диспетчер в одном `JobsModule`, но таблицы и назначения остаются различимыми. Redis/BullMQ нужен только при измеренном дефиците пропускной способности или необходимости отдельного worker deployment.

## Обязательные jobs

- истечение неоплаченного invoice;
- удаление временного DOCX после истечения срока;
- отправка Telegram-уведомлений;
- анализ документа и page rendering;
- компиляция;
- сборка/пересборка архива;
- удаление скачанного архива по `deleteAfter`;
- recovery зависших compilation/production jobs.

## Защита от потерь

Удаление storage object выполняется идемпотентно. Если object уже отсутствует, metadata всё равно переводится в `DELETED`. Ошибку внешнего провайдера нельзя маскировать успешным статусом. Для каждой задачи сохраняются attempts, last error без чувствительных данных и время следующего запуска.

## Платежи этапа 5

Выпуск создаёт `EXPIRE_INVOICE`; реквизиты показываются клиенту синхронно в защищённом checkout flow. Submission создаёт `SEND_PAYMENT_REVIEW_NOTIFICATION`; review создаёт result notification и только при подтверждении — `payment.confirmed.v1` для production consumer. Отклонение не создаёт outbox без consumer. Payload не содержит реквизитов, TXID и receipt content.

## Компиляция этапа 6

`CompilationJob` создаётся в одной транзакции с `Compilation(QUEUED)` и audit event. Worker использует lease, attempts и heartbeat; late completion проверяет `RUNNING` status перед публикацией. Результат остаётся в агрегате и job; отдельный outbox без consumer не создаётся.

## Производство этапа 7

Production worker обрабатывает `payment.confirmed.v1` и `order.production-hold-released.v1`. Если заказ уже полностью `PAID` и hold снят, создаётся ровно один job с key `initial:{orderId}` и заказ переходит в `QUEUED`; в той же транзакции пишется `production.job-queued.v1`, по которому тот же worker запускает компиляцию от системного актора (ключ `auto-compile:{jobId}`) и ставит админу `BotNotification` `PRODUCTION_JOB_QUEUED` (ошибки предусловий не ретраятся, код пишется в `failureCode` задания). Компилятор при `COMPLETED` пишет `compilation.completed.v1` → уведомление `PRODUCTION_COMPILATION_READY` и, при `PRODUCTION_AUTO_NC_ENABLED=true`, генерация NC; событие частичной оплаты помечается обработанным без запуска производства. `PRODUCTION_NC_READY` фиксирует profile/manifest checksums. Завершение всех обязательных операций переводит агрегат в `READY` и создаёт `delivery.ready.v1`; отдельное production-событие без consumer не создаётся.

## Архив и выдача этапа 8

`delivery.confirmed.v1` после перехода заказа в `COMPLETED` идемпотентно создаёт final archive/version и generation job по snapshot. Snapshot явно содержит `orderStatus=COMPLETED` и финальную `orderVersion`. Первое явное подтверждение полностью переданного admin stream создаёт delete job на фиксированные 48 часов; повторные confirmations не сдвигают срок. Generation/delete jobs используют условные состояния, version lock, attempts/backoff и точный object key.

`delivery.ready.v1` создаётся только при переходе всего заказа в `READY`; consumer создаёт `FINAL_DELIVERY`. Для `CLIENT_NOTEBOOK` отдельное `delivery.notebook-intake-required.v1` создаётся вместе с initial production job. Proposal send/expiry/reminder/confirmation-request представлены versioned durable jobs; notification failure не меняет бизнес-состояние. Завершение создаёт один `delivery.confirmed.v1` и `ORDER_COMPLETED`.

## Plotter gateway этапа 9A

Agent events хранятся отдельно со strict payload, lease epoch, sequence и idempotency. Только terminal completion завершает run/job и создаёт существующие production/delivery facts. Sequence gap, alarm, disconnect и unknown state требуют reconciliation; heartbeat не является safety interlock.
