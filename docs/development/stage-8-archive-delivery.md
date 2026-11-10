# Этап 8 — ArchiveModule и DeliveryModule

## Роль

Ты работаешь как Senior/Staff Backend Engineer. Реализуй безопасное формирование финального архива заказа, контролируемое скачивание/удаление и полный процесс физической выдачи клиенту.

Не начинай PlotterGateway, local agent, Serial/WebSocket/Wi-Fi интеграцию и автоматическую отправку G-code на ESP32.

Перед изменениями изучи:

- `AGENTS.md`, если он существует;
- `docs/architecture/overview.md`;
- `docs/architecture/modules.md`;
- `docs/architecture/database.md`;
- `docs/architecture/storage.md`;
- `docs/architecture/events.md`;
- `docs/architecture/risks.md`;
- `docs/business/order-lifecycle.md`;
- `docs/business/delivery.md`;
- `docs/development/stage-3-orders-docx.md`;
- `docs/development/stage-5-payments.md`;
- `docs/development/stage-7-production-nc.md`;
- фактический код, migrations, storage contracts, jobs/outbox и tests предыдущих этапов;
- текущее состояние Git и незакоммиченные изменения.

Не дублируй storage, audit, jobs и authorization. Не перезаписывай пользовательские изменения.

## Цель

После этапа:

1. Для готового заказа формируется versioned ZIP из проверенных artifacts.
2. Архив содержит `manifest.json`, безопасный `report.md`, исходный DOCX и validated NC по страницам/инструментам.
3. Включение PDF-чека выполняется только по утверждённой privacy policy.
4. Архив нельзя удалить до подтверждённого первого скачивания администратором.
5. После первого подтверждённого скачивания запускается срок хранения 48 часов.
6. Удаление выполняется надёжной идемпотентной job и сохраняет metadata/audit.
7. Архив можно регенерировать новой версией, если исходные artifacts ещё существуют.
8. Администратор предлагает место и время встречи.
9. Клиент принимает или отклоняет предложение.
10. Фактическая передача и получение подтверждаются без потери истории.
11. После выполнения утверждённого правила выдачи заказ становится `COMPLETED`.

## Границы этапа

### Входит

- `ArchiveModule`;
- snapshot состава архива;
- streaming ZIP generation;
- `manifest.json` и `report.md`;
- versioned archive artifacts;
- admin-only download;
- надёжная фиксация первого скачивания;
- удаление через 48 часов после первого подтверждённого скачивания;
- regeneration;
- `DeliveryModule`;
- предложения встречи;
- intake тетради клиента и финальная выдача;
- admin/client confirmations;
- reminder/expiry jobs;
- audit, authorization, retention и concurrency tests.

### Не входит

- отправка ZIP клиенту;
- публичные постоянные ссылки;
- облачная синхронизация с Drive/Dropbox;
- email/SMS;
- курьерская доставка и геотрекинг;
- онлайн-календарь внешнего провайдера;
- электронная подпись;
- фискальный чек;
- автоматическое удаление финансовой/audit metadata;
- PlotterGateway и local agent;
- повторная генерация отсутствующих NC без нового Compilation.

## Блокирующие решения владельца

До production необходимо утвердить:

1. Включать ли банковский PDF-чек в ZIP. Он содержит финансовые и персональные данные; рекомендация — хранить отдельно и включать только при реальной операционной необходимости.
2. Что именно входит в `report.md`. Рекомендация — события и решения, а не полная Telegram-переписка.
3. Срок хранения исходного DOCX, NC и receipt после удаления ZIP.
4. Начинаются ли 48 часов с первого скачивания или последнего. Рекомендация — с первого подтверждённого скачивания.
5. Что считать подтверждённым скачиванием: контролируемый backend download + admin confirmation рекомендуется; простая выдача signed URL недостаточна.
6. Разрешена ли регенерация после удаления архива и сколько версий хранить.
7. Нужно ли шифрование архива. Парольный ZIP не добавлять без утверждённого безопасного формата и процесса передачи пароля.
8. Достаточно ли admin confirmation фактической выдачи для `COMPLETED`, или обязательно подтверждение клиента.
9. Срок действия предложения встречи.
10. Разрешённые места/формат адреса и кто может вводить произвольную локацию.
11. Правила переноса/отмены встречи.
12. Сколько напоминаний отправлять и за какое время.
13. Что делать, если клиент не приходит или не подтверждает получение.
14. Для тетради клиента: отдельная встреча для передачи тетради, условия хранения и подтверждение возврата.

Не кодируй неутверждённые retention/completion правила скрытыми defaults.

## Архитектурные границы

```text
ProductionCompleted
  -> ArchiveApplicationService
       -> Orders read contract
       -> Payments read contract
       -> Compiler/Production artifact read contract
       -> StorageModule
       -> Jobs/Outbox

Order READY
  -> DeliveryApplicationService
       -> Delivery proposals
       -> Notifications
       -> Orders completion contract
```

- `ArchiveModule` собирает производный artifact, но не владеет исходными файлами.
- `StorageModule` выполняет операции с objects, но не решает retention.
- `DeliveryModule` владеет встречами и фактом передачи, но не изменяет production job.
- `OrdersModule` выполняет агрегированный переход `READY -> COMPLETED` только после утверждённых prerequisites.
- `BotModule` отображает workflow, но не генерирует ZIP и не вычисляет сроки удаления.
- Audit events не заменяют технические storage logs и наоборот.

## Предлагаемая структура

Создавай только используемые файлы:

```text
src/modules/
  archive/
    archive.module.ts
    archive-application.service.ts
    archive-generator.service.ts
    archive-manifest.service.ts
    archive-report.service.ts
    archive-retention.service.ts
    archive.types.ts
    *.spec.ts

  delivery/
    delivery.module.ts
    delivery-application.service.ts
    delivery-proposal.service.ts
    delivery-state.ts
    delivery.types.ts
    dto/
    *.spec.ts
```

Если manifest/report — небольшие чистые функции, не создавай для каждой лишний Nest provider. ZIP writer должен быть скрыт за небольшим adapter только при реальной заменяемости библиотеки.

## 1. Состояния Archive

```text
QUEUED -> GENERATING -> READY -> DOWNLOAD_STARTED -> DOWNLOADED
   |          |           |              |              |-> DELETE_SCHEDULED
   |          |-> FAILED  |              `-> READY      |-> DELETED
   `-> CANCELLED          `-> SUPERSEDED               `-> DELETE_FAILED
```

Состояния можно упростить, если download attempts вынесены отдельно. Обязательные факты не должны теряться.

Правила:

- один active generation job на archive version;
- готовый архив неизменяем;
- новый состав создаёт новую version, а не заменяет object;
- `SUPERSEDED` не означает немедленное удаление без retention policy;
- `DELETED` означает удаление ZIP object, но не metadata/manifest checksums;
- ошибка generation/delete имеет retry и безопасный failure code;
- повторная job идемпотентна;
- архив не становится ready, пока все entries/checksums не проверены.

## 2. Модель Archive

```text
Archive
- id
- orderId
- version
- status
- sourceSnapshot
- sourceSnapshotChecksum
- manifestChecksum: nullable
- storageKey: nullable
- sha256: nullable
- sizeBytes: nullable
- entryCount: nullable
- generatedAt: nullable
- firstDownloadStartedAt: nullable
- firstDownloadedAt: nullable
- deleteAfter: nullable
- deletedAt: nullable
- failureCode: nullable
- versionLock
- createdAt
- updatedAt
```

Unique `(orderId, version)`. Индексы минимум по `(status, deleteAfter)` и `orderId`.

`sourceSnapshot` содержит только IDs, versions, checksums и archive entry paths. Signed URLs, storage credentials и персональные данные туда не входят.

Дополнительная модель попыток:

```text
ArchiveDownload
- id
- archiveId
- requestedByUserId
- status: STARTED | STREAM_COMPLETED | CONFIRMED | FAILED | ABORTED
- startedAt
- streamCompletedAt: nullable
- confirmedAt: nullable
- failureCode: nullable
- requestId
```

## 3. Когда формировать архив

Финальный production archive создаётся после:

- подтверждённой initial оплаты;
- оплаты обязательных surcharge invoices;
- completed/validated compilation;
- наличия всех production NC artifacts;
- завершения обязательных production jobs либо утверждённого правила «архив до физической печати»;
- отсутствия active artifact replacement.

Рекомендуется формировать финальный ZIP после `ProductionCompleted`, потому что до этого состав NC может измениться.

Если требуется архив сразу после оплаты, создавай отдельный тип `PAYMENT_SNAPSHOT`, а не называй неполный ZIP финальным production archive.

Событие/outbox должно создавать archive job один раз по idempotency key `final:{orderId}:{sourceSnapshotChecksum}`.

## 4. Source snapshot

Перед генерацией в короткой DB transaction собрать immutable snapshot:

```text
order public ID и version
source DOCX file ID/checksum
validated compilation ID/version
NC artifact IDs/page/tool/checksums
production manifest ID/checksum
payment receipt IDs/checksums, если разрешено policy
список audit events/report fields
archive schema version
```

После transaction worker читает только snapshot. Если object checksum не совпадает, generation завершается `SOURCE_CHECKSUM_MISMATCH`, а не архивирует другой файл.

Изменение source/compilation после snapshot создаёт новую archive version.

## 5. Структура ZIP

Рекомендуемая структура:

```text
ORDER-PUBLIC-ID/
  DOCX/
    source.docx

  NC/
    page-001/
      01-blue.nc
      02-red.nc
      03-pencil.nc
    page-002/
      01-blue.nc

  PAYMENT/
    receipt.pdf              # только если policy явно разрешает

  manifest.json
  report.md
```

Правила путей:

- только server-generated ASCII-safe entry names;
- никаких `..`, absolute paths, drive prefixes, NUL и backslash ambiguity;
- исходный filename клиента не используется;
- page/tool sequence соответствует production manifest;
- duplicate/case-colliding entry paths запрещены;
- максимальная длина path/entry name ограничена;
- директории/entries сортируются детерминированно.

## 6. manifest.json

Manifest имеет versioned JSON schema:

```text
schemaVersion
archiveId/version
orderPublicId
generatedAt
sourceSnapshotChecksum
compiler/generator/profile versions
entries[]:
  path
  kind
  pageNumber: nullable
  toolCode: nullable
  sizeBytes
  sha256
orderSummary
productionSummary
retentionPolicy
warnings[]
```

Требования:

- canonical/deterministic JSON serialization;
- entry checksum относится к uncompressed content;
- manifest не содержит свой checksum внутри самого себя, если это создаёт рекурсию; внешний DB/archive metadata хранит manifest checksum;
- никаких токенов, signed URLs, внутренних filesystem paths и raw Telegram updates;
- payment details минимизированы;
- все timestamps UTC ISO 8601;
- schema validator и round-trip test обязательны.

## 7. report.md

`report.md` предназначен оператору/владельцу и не должен быть дампом Telegram-чата.

Рекомендуемое содержимое:

- public order ID;
- безопасная информация о клиенте, только если утверждено;
- тариф/страницы/носитель/почерк/инструменты по snapshot;
- invoice/payment statuses без card number, wallet details и TXID, если он не нужен;
- значимые `OrderEvent` с timestamp и actor kind;
- compilation/production summary;
- warnings, manual overrides и причины reprint;
- delivery status без точного адреса после завершения, если он не нужен архиву;
- checksums/versions reference.

Не включать:

- bot token, API keys, credentials;
- полный Telegram ID + username + имя одновременно без необходимости;
- полную переписку;
- текст DOCX;
- stack traces;
- signed URLs/storage keys;
- полный номер карты;
- exchange provider API response;
- внутренние SQL/Prisma errors.

Markdown escaping обязателен для пользовательских строк.

## 8. Receipt policy

Receipt — наиболее чувствительный entry.

Если владелец подтверждает включение:

- архив доступен только администратору;
- manifest помечает entry как sensitive;
- перед добавлением повторно проверяется checksum/status receipt;
- PDF не переименовывается по имени клиента;
- retention ZIP не заменяет отдельную финансовую retention policy;
- удаление ZIP не означает автоматическое удаление receipt source object;
- report не дублирует содержимое receipt.

Если включение не подтверждено, `PAYMENT/` отсутствует, а manifest содержит только безопасную ссылку на факт подтверждённой оплаты без storage ID.

## 9. Streaming ZIP generation

Генерация должна быть потоковой:

- object storage read streams -> ZIP stream -> private archive object;
- не загружать весь DOCX/NC/receipt/ZIP в память;
- не собирать весь ZIP на ephemeral disk без измеренной необходимости;
- ограничить total uncompressed size, entry count и generation time;
- перепроверять размер/checksum каждого source stream;
- при ошибке закрыть streams и удалить incomplete multipart upload/object;
- использовать deterministic compression level, order и entry timestamps;
- не следовать symlink;
- не включать директорию по glob;
- список entries только из source snapshot allowlist;
- архив после upload перечитывается/проверяется структурно и по checksum до `READY`.

ZIP library выбирается после проверки Node.js 24 compatibility, streaming, ZIP64 и active maintenance. Не писать собственную реализацию ZIP.

## 10. Детерминизм и версии

Для одного `sourceSnapshot`, archive schema и generator version желательно получать byte-identical ZIP. Если ZIP library добавляет нестабильные metadata, минимум гарантировать одинаковый manifest и entry checksums, а причину различия документировать.

Generator version/checksum сохраняется. Изменение структуры, compression policy или report format создаёт новую archive version.

## 11. Скачивание

Простое создание signed URL не доказывает, что файл скачан. Нельзя устанавливать `downloadedAt` при показе кнопки.

Рекомендуемый flow:

1. Администратор запрашивает download.
2. Backend проверяет admin authorization и archive `READY`.
3. Создаёт `ArchiveDownload(STARTED)`.
4. Передаёт файл через контролируемый authenticated streaming endpoint либо approved provider audit callback.
5. После успешного завершения stream ставит `STREAM_COMPLETED`.
6. Администратор явно нажимает «Скачивание подтверждено» либо provider даёт надёжное completion event.
7. Только тогда один раз фиксируются `firstDownloadedAt` и `deleteAfter = firstDownloadedAt + 48 hours`.
8. Создаётся delete job и audit event.

Если Railway bandwidth делает proxy download неприемлемым, signed URL + explicit admin confirmation допустим. Кнопка подтверждения должна показывать archive ID/checksum/size и предупреждение о запуске таймера удаления.

Повторные скачивания не продлевают `deleteAfter`, если владелец не утвердил обратное.

## 12. Удаление архива

Delete job выполняет:

1. Проверяет archive status и `firstDownloadedAt`.
2. Проверяет `deleteAfter <= now`.
3. Проверяет отсутствие active generation/download lock.
4. Идемпотентно удаляет ZIP object.
5. Проверяет отсутствие object либо получает подтверждение provider.
6. Ставит `DELETED`, `deletedAt`.
7. Сохраняет metadata, manifest checksum, source snapshot и audit.

Запрещено удалять:

- архив без `firstDownloadedAt`;
- архив раньше `deleteAfter`;
- source DOCX, NC, receipt или handwriting assets как побочный эффект удаления ZIP;
- новую archive version по ключу старой;
- broad prefix/directory вместо точного object key.

`DELETE_FAILED` повторяется с backoff. Ошибка удаления не скрывается успешным статусом.

## 13. Регенерация

Регенерация создаёт новую version, если:

- все обязательные source objects существуют;
- checksums совпадают;
- requester — администратор;
- причина сохранена;
- текущий source snapshot совместим либо создаётся новый snapshot.

Если исходный NC/DOCX уже удалён, не пытайся восстановить его из metadata. Требуется новая compilation либо архив считается невосстановимым.

Регенерация не сбрасывает audit старой версии и не использует тот же storage key.

## 14. Delivery и предложения встречи

Используй отдельные сущности для истории предложений и факта передачи.

```text
Delivery
- id
- orderId: unique
- type: FINAL_DELIVERY
- status: SCHEDULING | SCHEDULED | HANDED_OVER | CONFIRMED | CANCELLED
- acceptedProposalId: nullable
- handedOverAt: nullable
- adminConfirmedAt: nullable
- clientConfirmedAt: nullable
- completionRuleVersion
- version
- createdAt
- updatedAt

DeliveryProposal
- id
- deliveryId
- sequenceNumber
- status: PROPOSED | ACCEPTED | DECLINED | EXPIRED | CANCELLED
- location
- startsAt
- endsAt
- timezone
- clientResponseMessage: nullable
- proposedByUserId
- respondedAt: nullable
- expiresAt
- version
- createdAt
```

Правила:

- proposal не перезаписывается новым временем;
- один delivery имеет не более одного active/accepted proposal;
- новое предложение отменяет предыдущее active только транзакционно;
- место и время валидируются server-side;
- `startsAt < endsAt`, оба значения в будущем при создании;
- в БД хранится UTC, пользователю показывается `Asia/Bishkek`;
- response принимает только владелец заказа;
- клиент не может изменить location/time через callback;
- после `ACCEPTED` изменение создаёт новое предложение и сохраняет историю;
- `READY` order является prerequisite финальной выдачи.

## 15. Тетрадь клиента

Носитель `CLIENT_NOTEBOOK` требует предварительной встречи до производства. Не маскируй её финальной выдачей.

Используй общий appointment/proposal механизм с типом:

```text
CLIENT_NOTEBOOK_INTAKE
FINAL_DELIVERY
```

Для intake фиксируется:

- согласованное предложение;
- факт получения тетради администратором;
- timestamp и actor;
- безопасное описание/идентификатор тетради без лишних персональных данных;
- состояние `mediaAvailable` для production job;
- факт возврата вместе с финальной выдачей.

Production job для тетради клиента не становится `READY_TO_PRINT`, пока intake не подтверждён. Это должно быть явным hold, а не скрытым статусом заказа.

Не создавай полноценный складской модуль. Достаточно истории custody конкретного носителя заказа.

## 16. Delivery flow

Основной сценарий:

1. Order становится `READY`.
2. Durable job уведомляет администратора.
3. Администратор создаёт предложение места/интервала.
4. Клиент получает предложение.
5. Клиент принимает либо отклоняет с необязательным коротким сообщением.
6. При отклонении администратор создаёт новое предложение.
7. Перед встречей отправляется утверждённое напоминание.
8. Администратор подтверждает фактическую передачу.
9. Клиент подтверждает получение, если это требуется completion policy.
10. OrdersModule атомарно переводит `READY -> COMPLETED` и пишет событие.

Не считать отправку сообщения или принятие предложения фактической выдачей.

## 17. Подтверждение передачи

Admin action `HAND_OVER`:

- доступен только для `SCHEDULED` delivery;
- показывает order ID, клиента и accepted interval;
- требует confirmation screen;
- фиксирует actor/time;
- не может выполняться клиентом;
- идемпотентен.

Client action `CONFIRM_RECEIPT`:

- доступен только владельцу заказа после admin handover;
- не принимает произвольный order ID без ownership;
- фиксирует timestamp;
- повтор безопасен.

Completion policy:

- `ADMIN_ONLY`: заказ завершается после admin handover;
- `ADMIN_AND_CLIENT`: заказ завершается после обоих подтверждений;
- policy version фиксируется в Delivery при создании.

Выбор policy делает владелец до production. Не меняй правило задним числом для существующей Delivery.

## 18. Неявка, перенос и отмена

Стабильные сценарии:

- proposal expired до принятия;
- клиент отклонил;
- администратор отменил до принятия;
- встреча переносится после принятия;
- клиент не пришёл;
- администратор не смог встретиться;
- handover состоялся, клиент не подтвердил.

Каждый сценарий:

- создаёт событие с безопасным reason code;
- не удаляет предыдущие proposals;
- не переводит готовый заказ обратно в production;
- не завершает заказ автоматически без completion rule;
- не раскрывает точное место/личные сообщения в общих логах.

Свободный текст причины ограничен по длине, очищается для Telegram/Markdown и не заменяет reason code.

## 19. Напоминания

Используй durable jobs:

```text
EXPIRE_DELIVERY_PROPOSAL
SEND_DELIVERY_PROPOSAL
SEND_DELIVERY_REMINDER
SEND_HANDOVER_CONFIRMATION_REQUEST
```

Требования:

- reminder создаётся только после accepted proposal;
- изменение/отмена предложения отменяет старые jobs условным статусом/idempotency key;
- late reminder проверяет актуальную proposal version перед отправкой;
- timezone отображения `Asia/Bishkek`, расчёт jobs UTC;
- notification failure не меняет accepted status;
- retries ограничены;
- сообщение не содержит точный адрес в общих logs.

Не отправляй напоминания после `HANDED_OVER/CONFIRMED/CANCELLED`.

## 20. Telegram UX администратора

### Архивы

- список `READY`, `DOWNLOADED`, `DELETE_SCHEDULED`, `DELETE_FAILED`;
- archive ID/version/size/checksum;
- состав без sensitive details;
- скачать;
- подтвердить скачивание и запуск 48-часового таймера;
- увидеть `deleteAfter`;
- повторить failed generation/delete;
- регенерировать с обязательной причиной;
- посмотреть audit.

### Выдача

- список готовых заказов без активного предложения;
- создать предложение;
- увидеть accepted/declined/expired;
- перенести;
- подтвердить handover;
- запросить client confirmation;
- отметить неявку reason code;
- история предложений.

Все actions защищены server-side admin guard и optimistic version. Кнопка не является авторизацией.

## 21. Telegram UX клиента

- получить предложение с локальными датой/временем и безопасно отображаемым местом;
- принять;
- отклонить;
- отправить короткий комментарий;
- увидеть актуальное согласованное предложение;
- подтвердить получение после handover;
- не видеть archive/NC/payment receipt/internal audit.

Callback содержит opaque proposal/delivery ID и action, а сервер повторно проверяет ownership/status/version. Точный адрес не помещать в callback data.

## 22. Конкуренция и идемпотентность

Обязательные сценарии:

- два archive events создают одну version/job по snapshot checksum;
- два workers не публикуют разные objects одной version;
- generation и regeneration не используют один storage key;
- confirm download выполняется один раз и не продлевает timer повторно;
- download/delete race не удаляет active stream;
- delete job до срока ничего не удаляет;
- повторный delete отсутствующего object завершает metadata корректно;
- два proposals не становятся `ACCEPTED` одновременно;
- accept/decline race даёт один результат;
- reschedule инвалидирует старые reminder jobs;
- два handover callbacks дают одно событие;
- admin/client confirmation race не создаёт два `OrderCompleted`;
- late proposal action не изменяет новую version.

Используй unique constraints, row/version conditions и короткие транзакции. Process-local locks недостаточны.

## 23. Безопасность и приватность

- Archive и receipt доступны только администратору.
- Клиент имеет доступ только к своим delivery proposals.
- Public IDs не заменяют authorization.
- Archive object private, storage key не возвращается клиенту.
- Signed URLs короткоживущие и выдаются после повторной авторизации.
- ZIP entry paths генерируются сервером и защищены от Zip Slip.
- Все source checksums проверяются.
- Report/manifest проходят escaping и schema validation.
- Не логировать точное место встречи, receipt content, signed URLs, Telegram сообщения и персональные данные.
- Location/message имеют length limits.
- Backend download защищён rate limit и stream size/time limits.
- Archive generation не открывает/исполняет DOCX, PDF или NC; только читает проверенные bytes.
- Не использовать shell `zip` с пользовательскими путями.
- Cleanup удаляет только точный validated object key.
- Retention jobs не принимают path из callback.

## 24. Конфигурация

Добавь только реально используемые параметры:

```env
ARCHIVE_WORKER_ENABLED=true
ARCHIVE_WORKER_CONCURRENCY=1
ARCHIVE_MAX_ENTRIES=
ARCHIVE_MAX_UNCOMPRESSED_SIZE_BYTES=
ARCHIVE_MAX_FILE_SIZE_BYTES=
ARCHIVE_GENERATION_TIMEOUT_MS=
ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS=48
ARCHIVE_DOWNLOAD_CONFIRMATION_REQUIRED=true

DELIVERY_TIMEZONE=Asia/Bishkek
DELIVERY_PROPOSAL_TTL_HOURS=
DELIVERY_REMINDER_BEFORE_MINUTES=
DELIVERY_COMPLETION_POLICY=ADMIN_AND_CLIENT
```

Правила:

- retention `48` валидируется и отражается клиенту/admin;
- policy, влияющая на существующий Delivery/Archive, snapshot-ится в запись;
- изменение env не меняет старые `deleteAfter`/completion rules;
- production не запускается с неограниченными archive sizes;
- секретов в этих значениях нет;
- storage credentials остаются общими валидированными переменными StorageModule;
- финальный env checklist включает только фактически использованные переменные.

## 25. Unit tests

### Archive

- deterministic entry order/path;
- Zip Slip/path collision rejection;
- manifest canonical serialization;
- report escaping/redaction;
- source snapshot/checksum validation;
- receipt inclusion policy;
- download confirmation policy;
- `deleteAfter = firstDownloadedAt + 48h`;
- repeat download не продлевает срок;
- delete eligibility;
- regeneration versioning;
- size/entry limits.

### Delivery

- state transitions;
- UTC/local timezone conversion на границах DST-independent зоны;
- startsAt/endsAt/expiry validation;
- ownership/admin authorization;
- accept/decline/reschedule;
- completion policy versions;
- notebook intake hold;
- reminder invalidation;
- repeated callbacks.

## 26. Integration tests

- migrations на чистой PostgreSQL;
- archive job/outbox атомарны;
- unique archive version/snapshot;
- два workers не публикуют duplicate;
- streaming storage contract и multipart cleanup;
- source checksum mismatch;
- download record/confirmation/delete job transaction;
- delete race с active download lock;
- `DELETE_FAILED` retry;
- только одно accepted proposal;
- proposal concurrency;
- delivery completion создаёт один order event;
- late reminder/version checks;
- notebook intake снимает media hold только один раз.

## 27. E2E tests

С fake Telegram и test object storage:

- ProductionCompleted создаёт archive job;
- valid archive содержит ожидаемые entries/manifest/report/checksums;
- не-admin не скачивает archive;
- клиент не видит archive menu;
- signed/proxy download не отмечает `DOWNLOADED` до утверждённого confirmation;
- confirm запускает 48-часовой timer;
- до срока ZIP существует;
- после срока delete job удаляет только ZIP;
- DOCX/NC/receipt sources не удаляются;
- regeneration создаёт новую version;
- order READY запускает delivery flow;
- клиент принимает/отклоняет только своё предложение;
- reschedule сохраняет историю;
- admin handover и client receipt завершают order по policy;
- тетрадь клиента требует intake до production readiness;
- notification failure не меняет бизнес-state;
- PlotterGateway не создаётся.

## 28. Golden/security tests

- Golden manifest/report/ZIP entry listing.
- Архив распаковывается стандартной библиотекой.
- Entry checksums совпадают после распаковки.
- Malicious filename не меняет path.
- Markdown injection escaped.
- Sensitive fields отсутствуют в report/manifest/logs.
- Oversized source/entry count блокирует generation.
- Truncated storage stream не публикует ready archive.
- ZIP download authorization и rate limits.
- Exact object-key deletion.
- Location privacy/log redaction.

Golden ZIP bytes обязательны только если выбранная библиотека обеспечивает детерминизм; иначе golden manifest + entry hashes.

## 29. Документация

После реализации обнови:

- `docs/architecture/storage.md`;
- `docs/architecture/modules.md`;
- `docs/architecture/database.md`;
- `docs/architecture/events.md`;
- `docs/business/delivery.md`;
- `docs/business/order-lifecycle.md`;
- `docs/development/environment.md`;
- `docs/development/testing.md`;
- `docs/development/implementation-status.md`;
- archive schema и retention policy;
- delivery operator runbook;
- privacy decision о receipt/report;
- ADR выбранной ZIP library/download confirmation mechanism, если решение долгоживущее.

## 30. Проверка перед завершением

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

- archive streaming/limits suite;
- manifest/report golden suite;
- storage checksum/delete suite;
- PostgreSQL concurrency suite;
- retention tests с fake clock;
- delivery state/timezone/reminder suite;
- privacy/log redaction checks;
- migration from clean database;
- secret scan tracked files.

Не объявляй этап завершённым, если архив помечается скачанным при простом создании ссылки, удаляется до подтверждения, содержит неутверждённые персональные данные или Delivery завершается без принятого completion rule.

## Критерии завершения

Этап завершён, только если:

1. Archive строится из immutable source snapshot и проверяет каждый checksum.
2. ZIP создаётся streaming-ом с безопасными server-generated paths и limits.
3. Manifest/report версионированы, валидируются и не раскрывают лишние данные.
4. Receipt включается только по явной утверждённой policy.
5. Архив доступен только администратору.
6. `firstDownloadedAt` фиксируется надёжным подтверждённым flow, а не показом кнопки/signed URL.
7. ZIP не удаляется до первого скачивания и удаляется идемпотентно через 48 часов после него.
8. Удаление ZIP не удаляет source artifacts и handwriting assets.
9. Regeneration создаёт новую version и сохраняет историю.
10. Delivery proposals сохраняют историю, ownership и timezone корректны.
11. Handover/client confirmation завершают заказ только по versioned completion policy.
12. Носитель клиента имеет отдельный intake/custody flow.
13. Unit, integration, archive security, retention и Telegram e2e тесты проходят.
14. PlotterGateway/local agent не реализованы.
15. Документация соответствует фактической retention/privacy policy.

## Формат итогового отчёта

После реализации сообщи только:

- какие модули, migrations, archive schemas и зависимости добавлены;
- утверждённый состав ZIP и privacy policy;
- как фиксируется скачивание и рассчитывается удаление;
- какой completion rule используется для выдачи;
- результаты streaming, retention, concurrency и privacy tests;
- что осталось заблокировано;
- какие решения нужны перед этапом 9.

После этого остановись и не начинай PlotterGateway без явного разрешения.

## Официальные источники

- [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- [ZIP Application Note](https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT)
- [PostgreSQL transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
