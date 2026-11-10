# Ручной production runbook

## Перед запуском

1. Убедиться, что job использует ожидаемые compilation и `VERIFIED` profile ID/version/checksum.
2. Просмотреть SVG/toolpath preview и manifest sequence.
3. Закрепить правильный лист по media placement; проверить clamps и forbidden zones.
4. Выполнить origin/homing согласно profile вручную; backend не делает `$H`.
5. Установить указанный инструмент при поднятом пере.
6. Скачать NC только через admin action и сверить SHA-256 с manifest.
7. Проверить доступность физической emergency stop и подтвердить весь checklist.

## Выполнение

Файлы выполняются строго в `operationSequence`. Перед каждым NC повторно проверить страницу, инструмент, origin и checksum. В backend `RUNNING/COMPLETED` означают ручное подтверждение оператора, а не GRBL `ok`.

## Abort и failure

При alarm, пропуске шага, повреждении бумаги, проблеме инструмента или расхождении checksum немедленно остановить оборудование локально. Не продолжать с середины NC автоматически. Зафиксировать стабильный failure code и краткую безопасную заметку. Повреждённая страница создаёт новый `REPRINT_PAGE`; изменение geometry/profile требует новой compilation/generation.

## Завершение

Убедиться, что последнее состояние — pen up, затем отметить operation completed. Job можно завершить только после всех operations. Старые run/artifacts не удаляются и не заменяются на месте.
