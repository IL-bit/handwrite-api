# Хранение файлов

## Решение

Постоянные файлы размещаются в S3-совместимом object storage, поддерживаемом из Railway. Локальная файловая система используется только как ограниченное временное пространство во время обработки. PostgreSQL хранит метаданные, checksum и object key.

`StorageModule` предоставляет узкий контракт: загрузить поток, открыть поток, получить metadata и удалить. Signed URL не реализован: на текущем этапе файл не выдаётся наружу. Бизнес-модули определяют срок хранения и права доступа.

## Ключи и доступ

```text
orders/{order-id}/source/{file-id}.docx
orders/{order-id}/payments/{file-id}.pdf
orders/{order-id}/production/{job-id}/nc/page-001/{tool}.nc
orders/{order-id}/production/{job-id}/manifest.json
archives/{order-id}/v{version}-{archive-id}.zip
handwritings/{owner-id}/{profile-id}/{asset-id}
```

Исходное имя клиента никогда не используется как путь. Bucket приватный. Signed URL живут минимально необходимое время. Доступ проверяется до их выдачи.

На этапе 3 реализован только prefix `orders/{order-id}/source/{file-id}.docx`. Конкретный S3-compatible provider и private bucket должны быть выбраны до production deploy.

На этапе 6 используется prefix `orders/{order-id}/compilations/{compilation-id}/`. В нём хранятся normalized/layout/vector/toolpath JSON, page SVG и manifest. Имена генерирует сервер; записи `CompilationArtifact` содержат SHA-256, size и media type. При failed job созданные objects удаляются best-effort и не публикуются в БД. Artifact read проверяет owner/admin, размер и checksum; public/signed URL не сохраняется.

На этапе 7 production artifacts используют отдельный job-scoped prefix. NC filename строится только из server-side stable tool code; пользовательские имена не участвуют. После upload stream перечитывается и сверяется по size/SHA-256 до DB publication. `ProductionArtifact` неизменяем, а новая генерация/reprint использует новый job/key. Клиентский доступ запрещён; текущий Telegram admin flow скачивает checksum-проверенный stream через backend. Короткоживущий signed URL остаётся не реализован, пока узкий `StoragePort` не получит provider-neutral контракт подписи.

## Безопасная загрузка

1. Проверить лимит 20 MB до и во время streaming upload.
2. Нормализовать только отображаемое имя; создать случайный object key.
3. Проверить extension, заявленный MIME и фактическую сигнатуру.
4. Для DOCX проверить корректный ZIP-контейнер, обязательные части и лимиты распаковки против zip bomb.
5. Для чека принимать только PDF и проверять сигнатуру/структуру; активное содержимое не исполнять.
6. Посчитать SHA-256 и сохранить metadata.
7. До окончания проверки держать файл в quarantine/pending status.

Антивирусное сканирование желательно до открытия LibreOffice; конкретный сервис выбирается после проверки ограничений Railway.

## Сроки хранения

- Неоплаченный source DOCX: удалить после истечения соответствующего initial invoice, если нет другого действующего счёта и заказ не оплачен.
- Receipt: срок определяется юридической/бухгалтерской политикой, а не двухдневным сроком архива.
- Финальный archive: не удалять до первого администраторского скачивания; затем `deleteAfter = downloadedAt + 2 days`.
- Individual handwriting: постоянный пользовательский asset, не связан с cleanup заказа.

Archive является производным файлом. Первичные metadata, финансовый журнал и checksums остаются после его удаления.

## Archive этапа 8

`ArchiveModule` передаёт разрешённые source streams напрямую в `yazl`, а ZIP stream — в существующий private `StoragePort`; весь архив и исходники не буферизуются. Каждый source сверяется по size/SHA-256, entry paths генерируются сервером, collision/Zip Slip блокируются. Snapshot хранит IDs, версии, checksums и ZIP paths, но не storage keys или URL. После upload размер и central directory повторно проверяются независимым `yauzl` через bounded range reads; metadata, manifest checksum и source snapshot остаются после удаления ZIP.

ZIP доступен только через контролируемый admin flow. Завершение stream само по себе не запускает retention: администратор отдельно подтверждает скачивание. Только первое подтверждение фиксирует `deleteAfter = confirmedAt + 48 hours`; повторные скачивания срок не продлевают. Delete job блокирует новые stream, удаляет только точный versioned key и не затрагивает DOCX, NC, receipt или handwriting assets.

PDF-чек не включается: отдельная финансовая retention policy и операционная необходимость владельцем не утверждены. `report.md` содержит только безопасные состояния и события без переписки, storage paths, платёжных реквизитов и идентификаторов Telegram.

## Receipt этапа 5

Private key имеет вид `orders/{order-id}/payments/{server-generated-id}.pdf`; исходное имя не входит в key. Доступ к stream выдаётся только после server-side admin authorization, signed URL не реализован.

Receipt upload выключен, пока одновременно не заданы положительный `PAYMENT_RECEIPT_MAX_SIZE_BYTES` и `PAYMENT_RECEIPT_RETENTION_DAYS`. После утверждения PDF ограничивается во время streaming, проверяется по signature, parser structure, page count и active-content markers, получает SHA-256. Cleanup использует существующий идемпотентный storage deletion worker.
