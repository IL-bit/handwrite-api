# Профиль плоттера: замеры, загрузка, верификация

Без профиля в статусе `VERIFIED` производственный NC не создаётся. Профиль — версия
конфигурации станка в БД (`plotter_profiles`); env его не задаёт.

## Цепочка после оплаты

```text
оплата подтверждена → ProductionJob QUEUED            (автоматически)
  → production.job-queued.v1 → компиляция             (автоматически, ключ auto-compile:<jobId>)
  → уведомление админу «🏭 Заказ … оплачен …»
  → compilation.completed.v1 → «Компиляция готова, можно создавать NC»
  → (админ) «Создать NC · <профиль>»                   (или автоматически при PRODUCTION_AUTO_NC_ENABLED=true)
  → READY_TO_PRINT, кнопки «⬇️ Страница N · <инструмент>.nc» и «⬇️ manifest.json»
  → печать — только вручную, с чек-листом оператора
```

Если у компиляции не выполнено предусловие (нет маппинга инструментов, нет
завершённого анализа DOCX, шрифт не готов), задание остаётся `QUEUED`, код ошибки
записывается в `failureCode` задания и приходит в уведомлении. Повторно автоматически
это событие не обрабатывается — исправьте причину и нажмите «Скомпилировать».

## Система координат

Наш станок от нулевой точки ездит **только по X+ и Y−**: перо уходит вправо (X растёт)
и к оператору (Y уменьшается, координаты Y отрицательные).

```text
p_rot  = rotate(point, rotationDegrees)   // в системе листа: X вправо, Y вниз
X_mach = originX + axisDirections.x * p_rot.x
Y_mach = originY + axisDirections.y * p_rot.y
```

- `axisDirections = { "x": 1, "y": -1, "z": 1 }`.
- `workspace` — в координатах станка: `minXmm = 0`, `maxXmm = <ход X>`,
  `minYmm = −<ход Y>`, `maxYmm = 0`.
- `origin` в `supportedMediaPlacements[]` — координата станка **верхнего левого угла
  листа**. Лист занимает `X[originX .. originX + ширина]`, `Y[originY − высота .. originY]`.
- `forbiddenZones` и `clampForbiddenZones` — тоже координаты станка (с отрицательными Y).
- `penControl.upPositionMm / downPositionMm` — координаты Z станка как есть;
  `axisDirections.z` геометрию не меняет.
- G-code: `G21 G90`, абсолютные координаты; отрицательные Y — норма.

## 1. Замеры

1. Сохраните вывод `$$` (GRBL): `$100–$102` (steps/mm), `$110–$112` (max feed),
   `$120–$122` (acceleration), `$130–$132` (travel) → `stepsPerMmSnapshot`,
   `axisLimits`, `accelerationSnapshot`, `travelLimitsSnapshot`.
2. Определите ноль и направления осей: из нуля командой `G0 X10` перо должно уйти
   вправо, `G0 Y-10` — к оператору. Иначе `axisDirections` другие.
3. Измерьте рабочее поле (`workspace`) — не больше `travelLimitsSnapshot`.
4. Положения пера: `upPositionMm` (перо гарантированно над листом) и
   `downPositionMm` (рабочее касание), подача `feedMmPerMinute`.
5. Скорости рисования и холостых ходов (`feeds`) — не выше `axisLimits`.
6. Для каждого носителя (`A4_SHEETS`, `A5_SHEETS`, `NOTEBOOK_48`, … — код как у
   носителя в каталоге) положите лист, измерьте координату станка его верхнего левого
   угла (`originXmm/originYmm`), поворот, поля и зоны зажимов. Размер листа
   (`paperWidthMm/HeightMm`) должен совпадать с размером страницы компиляции ±0,001 мм.
7. Время смены пера/листа/инструмента → `calibration`.

## 2. Заполнение JSON

Возьмите шаблон [`plotter-profile.example.json`](plotter-profile.example.json).
В нём числа — заглушки. Два поля намеренно блокируют верификацию, пока вы их не
замените:

- `calibration.measuredAt` = `2099-01-01…` — поставьте дату фактических замеров;
- `supportedMediaPlacements[].isVerified` = `false` — поставьте `true` только после
  проверки положения листа на станке.

Формат файла: `{ plotterCode, firmwareName, firmwareVersion, configuration }`, где
`configuration` — `PlotterProfileConfiguration` (неизвестные поля запрещены).

## 3. Загрузка в боте

Админ-меню → «🖨 Профиль плоттера» (или `/plotter_profiles`). Отправьте `.json`-файл
с подписью `/plotter_profile`. Бот создаст черновик (`DRAFT`) новой версии или
покажет поле с ошибкой, например `configuration.supportedMediaPlacements[0].originYmm`
(лист выходит за рабочее поле — проверьте знак Y и `axisDirections`).

Аудит: `CREATE_PLOTTER_PROFILE`, `VERIFY_PLOTTER_PROFILE`, `RETIRE_PLOTTER_PROFILE`.

## 4. Верификация

На экране профиля → «✅ Верифицировать» → бот покажет 9 пунктов чек-листа
(прошивка, рабочее поле, оси и ноль, homing/limits, перо, подачи, носители,
аварийная остановка, тестовый NC). «✅ Всё проверено» переводит профиль в `VERIFIED`.
Верификация отклоняется, если в профиле остались заглушки (дата замеров в будущем,
непроверенный носитель) или у того же `plotterCode` уже есть `VERIFIED`-профиль —
сначала снимите старый кнопкой «🗄 Снять с производства».

Заполните `docs/operations/hardware-acceptance-report.md` фактическими значениями.

## 5. Генерация и скачивание NC

Экран задания показывает, чего не хватает:

- «⛔ Нет проверенного профиля плоттера — NC создать нельзя» + кнопка профиля;
- «⛔ Профиль `<code> vN` не поддерживает носитель `<код>`»;
- после ошибки генерации — код (`WORKSPACE_OUT_OF_BOUNDS`,
  `FORBIDDEN_ZONE_INTERSECTION`, `Media placement does not match page size` с
  фактическим и ожидаемым размером) и кнопка «🔁 Повторить генерацию» (задание
  возвращается из `FAILED` в `QUEUED`, аудит `RETRY_PRODUCTION_NC_GENERATION`).

Файлы называются `<publicId>-p<NNN>-<NN>-<tool>.nc` и `<publicId>-manifest.json`;
с каждым файлом бот присылает SHA-256. Перед печатью тестового листа убедитесь, что
текст не зеркальный и не перевёрнут.
