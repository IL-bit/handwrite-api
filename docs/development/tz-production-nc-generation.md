# ТЗ: после оплаты не создаётся `.nc` (цепочка «оплата → компиляция → NC» обрывается)

Дата: 17.11.2026 · Ветка-основа: `main`

## 0. Симптом

1. Клиент оформляет заказ, оплачивает, администратор подтверждает оплату — этот участок
   работает полностью (заказ `PAID`, клиент получает уведомление).
2. Дальше ничего не происходит: `.nc`-файлы не появляются, скачать нечего, «Начать
   производство» недоступно.

Ограничение железа (важно для п. 2.4): **плоттер ездит только по X+ и Y−** от нулевой точки.
Ноль — угол рабочего поля; перо из нуля может уходить вправо (X растёт) и «вниз»/к оператору
(Y уменьшается, координаты Y отрицательные).

## 1. Причина (по коду)

Цепочка после подтверждения оплаты:

```text
PaymentReviewService.confirm  → outbox payment.confirmed.v1
ProductionOutboxWorker        → ensureInitialForPaidOrder → ProductionJob QUEUED, Order QUEUED   ✅ автоматически
(админ) «Скомпилировать»       → CompilationApplicationService.startCompilation → Compilation     ⚠️ только вручную
(админ) «Создать/обновить NC»  → ProductionCompilerService.generate(job, compilation, profile)  ❌ недостижимо
```

| #   | Где                                                                                     | Что происходит                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A   | `src/modules/production/plotter-profile.service.ts` (`createDraft`, `verify`, `retire`) | **Главная причина.** Сервис профиля плоттера нигде не вызывается — ни команды бота, ни кнопки, ни seed/миграции. В БД нет ни одного `PlotterProfile` со статусом `VERIFIED`. `docs/operations/hardware-acceptance-report.md` прямо говорит: «production NC заблокирован».                                                                                                                                                             |
| B   | `bot.service.ts` `showProductionJob` (~стр. 7314–7345)                                  | Кнопки «Создать/обновить NC · …» строятся из `plotterProfile.findMany({ status: 'VERIFIED' })`. Профилей нет → **кнопок нет вообще**, без пояснения. Администратор видит экран задания, но шага «создать NC» на нём просто не существует.                                                                                                                                                                                             |
| C   | `ProductionOutboxWorker` / `compilation-application.service.ts:71`                      | Компиляция после оплаты **не запускается автоматически**: только кнопкой «Скомпилировать» (`p:c:`) или `/compile`. О появлении нового задания администратор не уведомляется. Пока задание не открыто вручную, оно молча лежит в `QUEUED`.                                                                                                                                                                                             |
| D   | `workspace-placement.ts` `placePoint`, `gcode-generator.ts`                             | `axisDirections` в профиле валидируется (`plotter-profile.validation.ts:118`), но **нигде не применяется**. Координаты страницы (Y растёт вниз от верхнего края, как в SVG-превью) переносятся в станок как `origin + y`, то есть только в Y+. Для станка X+/Y− это означает: либо `WORKSPACE_OUT_OF_BOUNDS`, либо (если подогнать `originY`) зеркально перевёрнутый по вертикали текст. Поворотами 0/90/180/270 зеркало не получить. |
| E   | `workspace-validator.ts`, `plotter-profile.validation.ts:242–262`                       | Прямоугольник листа на станке считается как `[origin, origin + size]` — тоже только в положительную сторону. При `axisDirections.y = -1` проверки границ и зон зажимов должны строить прямоугольник `[originY − height, originY]`.                                                                                                                                                                                                    |
| F   | `production-compiler.service.ts:287–294`                                                | NC требует `supportedMediaPlacements` с `mediaTypeCode`, совпадающим с носителем заказа (`A4_SHEETS`, `A5_SHEETS`, `NOTEBOOK_48`, …) и `isVerified: true`, и совпадения размеров страницы из PAGE_LAYOUT с `paperWidthMm/HeightMm` (±0,001 мм). Без этого — `Unsupported media placement` / `Media placement does not match page size`.                                                                                               |
| G   | `bot.service.ts` обработчик ошибок; `/production_download`                              | Ошибки генерации (`Completed compilation is required`, `Verified plotter profile is required`, `WORKSPACE_OUT_OF_BOUNDS`, …) приходят как общий «Конфликт/Недостаточно прав», без кода. Скачивание `.nc` — только командой `/production_download <artifactId>`, ID артефакта нигде в интерфейсе не показан.                                                                                                                           |

## 2. Что сделать

### 2.1 Подтверждение причины (до правок)

1. В БД: `SELECT id, status, "plotterCode", version FROM plotter_profiles;` — ожидаемо пусто.
2. Для оплаченного заказа: есть `production_jobs` со статусом `QUEUED`, `compilationId IS NULL`;
   `compilations` по заказу нет или есть `COMPLETED`.
3. Если профиль `VERIFIED` всё-таки есть — проверить `supportedMediaPlacements` (п. F) и
   `failureCode` у задания; дальше по п. 2.5.

### 2.2 Управление профилем плоттера из бота (основное)

Админ-раздел «🖨 Профиль плоттера» (и дублирующие команды):

| Действие           | Команда / кнопка                                                                 | Сервис                                                        |
| ------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Загрузить черновик | отправить `.json`-файл с подписью `/plotter_profile`                             | `PlotterProfileService.createDraft`                           |
| Список             | `/plotter_profiles`                                                              | новый `list()`                                                |
| Просмотр           | кнопка профиля                                                                   | новый `get()` + сводка (workspace, оси, placements, checksum) |
| Верифицировать     | кнопка → экран с 9 пунктами `HardwareVerificationChecklist` → «✅ Всё проверено» | `PlotterProfileService.verify`                                |
| Вывести из работы  | кнопка «Снять с производства»                                                    | `PlotterProfileService.retire`                                |

- JSON-файл содержит `plotterCode`, `firmwareName`, `firmwareVersion`, `configuration`
  (формат `PlotterProfileConfiguration`). Ошибки `parsePlotterProfileConfiguration` показывать
  с указанием поля, а не общим `INVALID_PLOTTER_PROFILE` (расширить валидатор: возвращать
  путь к первому неверному полю).
- В репозиторий положить шаблон `docs/operations/plotter-profile.example.json` под наш
  станок (X+/Y−, см. п. 2.4) с заглушками там, где нужны реальные замеры; заглушки
  нельзя верифицировать (валидатор отклоняет `measuredAt` в будущем / нулевые значения —
  уже частично есть).
- Аудит: `adminAuditEvent` для `PLOTTER_PROFILE_CREATED / VERIFIED / RETIRED` — проверить,
  что сервис уже пишет; если нет — добавить.

### 2.3 Автоматическая компиляция после оплаты

1. `ProductionOutboxWorker` после `ensureInitialForPaidOrder` создаёт outbox-событие
   `production.job-queued.v1`; его обработчик вызывает `startCompilation` от системного
   актора (новый метод `startCompilationForSystem(orderId, idempotencyKey)` без
   `assertAdmin`; ключ `auto-compile:<jobId>`).
2. Ошибки предусловий (`Tool mapping is required for …`, `Completed document analysis is
required`, `HANDWRITING_NOT_READY`) не ретраить бесконечно: записать `failureCode` в
   задание/компиляцию и уведомить администратора.
3. Уведомление администратору (Telegram): «🏭 Заказ `#<publicId>` оплачен и поставлен в
   производство. Компиляция: запущена / ошибка `<код>`» с кнопкой «Открыть задание».
4. По `compilation.completed` — второе уведомление «Компиляция готова, можно создавать NC».

### 2.4 Поддержка направлений осей X+ / Y− (обязательно для нашего станка)

Ввести единое преобразование «лист → станок» с учётом `axisDirections`:

```text
p_rot   = rotate(point, rotationDegrees)          // как сейчас, в системе листа, Y вниз
X_mach  = originX + axisDirections.x * p_rot.x
Y_mach  = originY + axisDirections.y * p_rot.y
```

- `origin` в `MediaPlacement` — координата станка **верхнего левого угла листа**
  (как оператор его кладёт). Для нашего станка `axisDirections = { x: 1, y: -1, z: ±1 }`:
  верх листа у `originY`, низ — у `originY − height`. Зеркала нет: Y листа «вниз» =
  движение станка в Y−.
- Применить в одном месте (`workspace-placement.ts`) и использовать в:
  `placePoint`; `WorkspaceValidator.validatePlacement` и `validatePath` (прямоугольник листа и
  печатная область = `[min(originY, originY + dirY·h), max(...)]`, аналогично для X);
  `plotter-profile.validation.ts` (проверка placement внутри workspace).
- `workspace` в профиле задаётся в координатах станка, для нашего случая
  `minXmm = 0, maxXmm = <ход X>, minYmm = −<ход Y>, maxYmm = 0`. Валидатор должен это
  принимать (сейчас принимает — `min < max`, проверить тестом).
- `axisDirections.z` применяется только к интерпретации `penControl` (документировать:
  `upPositionMm/downPositionMm` пишутся в координатах станка как есть).
- G-code остаётся `G21 G90`, абсолютные координаты, отрицательные Y — норма
  (`gcode-parser.ts` и `apps/plotter-agent/src/artifacts/validator.ts` минус уже
  допускают — покрыть тестом).
- Поднять `GCODE_GENERATOR_VERSION` → `grbl-lines-v2` (меняется геометрия вывода).
- В manifest и в экране задания показывать «Оси: X+ / Y−, ноль — верхний левый угол листа».

### 2.5 Экран производственного задания и диагностика

1. Если `VERIFIED`-профилей нет — вместо пропавших кнопок строка
   «⛔ Нет проверенного профиля плоттера — NC создать нельзя» и кнопка «🖨 Профиль плоттера».
2. Если профиль есть, но нет placement для носителя заказа — «Профиль `<code> v<n>` не
   поддерживает носитель `<mediaCode>`», кнопку NC не показывать.
3. После успешной генерации — список артефактов кнопками «⬇️ Страница N · <инструмент>.nc» и
   «⬇️ manifest.json» (callback `p:d:<artifactId>`), имя файла —
   `<publicId>-p<NNN>-<NN>-<tool>.nc` вместо `production-<uuid>.nc`.
4. Ошибки `generate` показывать с кодом (`failureCode`, `WORKSPACE_OUT_OF_BOUNDS`,
   `FORBIDDEN_ZONE_INTERSECTION`, `Media placement does not match page size` + фактический и
   ожидаемый размер). В лог `Telegram action rejected` писать `errorMessage` и для
   `ConflictException` из production.
5. Задание в `FAILED` после неудачной генерации — кнопка «Повторить генерацию» (вернуть в
   `QUEUED` через новый метод с аудитом), сейчас из `FAILED` выхода нет, кроме перепечатки.

### 2.6 Автогенерация NC (опционально, за флагом)

Флаг `PRODUCTION_AUTO_NC_ENABLED` (по умолчанию `false`): при `compilation.completed` и ровно
одном `VERIFIED`-профиле с подходящим placement — вызвать `generate` от системного актора.
Запуск печати остаётся **только ручным** с чек-листом.

## 3. Тесты

- `workspace-placement.spec`: точка `(10, 20)` на A4, `origin (5, 0)`, оси `x:1, y:−1` →
  `(15, −20)`; угол листа `(210, 297)` → `(215, −297)`; повороты 90/180/270 с `y:−1`.
- `workspace.spec`: placement A4 в workspace `X[0..300], Y[−420..0]` проходит; тот же
  placement при `y:+1` — `WORKSPACE_OUT_OF_BOUNDS`; зоны зажимов в отрицательной области.
- `gcode.spec`: сгенерированный файл содержит `Y-…`, проходит `GCodeValidator` и
  валидатор plotter-agent; при `y:+1` вывод совпадает со старым (регрессия).
- `plotter-profile.validation.spec`: пример `plotter-profile.example.json` (с реальными
  числами в тесте) валиден; ошибка возвращает путь поля.
- Бот: экран задания без профиля показывает предупреждение; загрузка JSON → черновик →
  верификация → появляется кнопка NC; кнопки скачивания отдают файл с верным SHA-256.
- Outbox: оплата → задание → автокомпиляция → уведомление админу; ошибка предусловия
  не ретраится больше 1 раза и видна в уведомлении.
- E2E (in-memory storage): `PAID` → `QUEUED` → compilation `COMPLETED` → `READY_TO_PRINT`
  с NC, все Y ≤ 0, все X ≥ 0.

## 4. Документация

- `docs/operations/plotter-profile.md` (новый): как снять замеры, заполнить JSON под X+/Y−,
  загрузить, верифицировать.
- `docs/architecture/plotter.md`, `stage-7-production-nc.md`: формула преобразования и смысл
  `origin` / `axisDirections`.
- `docs/operations/hardware-acceptance-report.md`: заполнить фактическими значениями при
  верификации профиля.
- `docs/development/environment.md`: `PRODUCTION_AUTO_NC_ENABLED`.

## 5. Критерии приёмки

1. После подтверждения оплаты администратор без команд получает уведомление о задании, а
   компиляция стартует сама.
2. Профиль плоттера загружается и верифицируется из бота; без профиля экран задания явно
   говорит, чего не хватает.
3. Кнопка «Создать NC» создаёт `.nc` по страницам/инструментам; все координаты в пределах
   X ≥ 0, Y ≤ 0; текст на тестовом листе не зеркальный и не перевёрнутый.
4. `.nc` и manifest скачиваются кнопками из экрана задания.
5. Для профиля с `axisDirections.y = +1` поведение не изменилось (регрессионные тесты).
6. `npm run lint`, `npm test`, тесты plotter-agent зелёные.

## 6. Вне рамок

- Автоматический запуск печати и отправка на станок без оператора.
- Изменение компилятора/раскладки страницы (система координат листа остаётся Y вниз).
- Реальные замеры станка — их делает владелец при верификации профиля.
