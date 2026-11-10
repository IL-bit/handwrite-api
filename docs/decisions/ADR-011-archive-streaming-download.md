# ADR-011: потоковый ZIP и подтверждение скачивания

## Статус

Принято для этапа 8.

## Решение

Final archive создаётся `yazl` как поток `StoragePort read streams -> ZIP -> private StoragePort object`. Библиотека поддерживает Node streams, ZIP64 и server-generated metadata; собственный ZIP writer и shell `zip` не используются. Entry timestamps/mode/order фиксированы для воспроизводимости. Source size/SHA-256 проверяется во время чтения; ошибка удаляет только точный incomplete archive key.

Скачивание выполняется контролируемым authenticated admin stream. `STREAM_COMPLETED` ещё не считается надёжным бизнес-подтверждением: администратор явно подтверждает archive ID/checksum/size. Только первое confirmation фиксирует `firstDownloadedAt` и неизменяемый `deleteAfter +48h`. Signed URL не используется как доказательство скачивания.

## Privacy

ZIP содержит source DOCX, выбранные validated NC, production manifest, canonical `manifest.json` и escaped `report.md`. Payment receipt отсутствует до отдельного решения владельца. Snapshot/manifest/report не содержат storage keys, URL, Telegram profile, платёжные реквизиты, сообщения или stack traces.

## Последствия

`yazl` является runtime dependency. После upload независимый `yauzl` повторно читает central directory через bounded `StoragePort.readRange` и сверяет точный порядок/состав entries без загрузки всего ZIP. Extracted checksums дополнительно проверяются тестом; byte determinism покрыт повторной генерацией.
