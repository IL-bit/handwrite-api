# Этап 7 — ProductionModule и генерация NC/G-code

## Роль

Ты работаешь как Senior/Staff Engineer с опытом NestJS, PostgreSQL, вычислительной геометрии, планирования производственных очередей, GRBL и безопасной генерации G-code.

Реализуй производственный MVP:

```text
оплаченный заказ
-> ProductionJob
-> проверенный CompilationResult этапа 6
-> размещение страницы в рабочем поле
-> WorkspaceValidator
-> GCodeGenerator
-> NC-файлы по странице и инструменту
-> manifest + инструкции оператору
-> ручное выполнение и фиксация статусов
```

На этом этапе backend не подключается к ESP32/GRBL и не отправляет команды на плоттер. Администратор скачивает проверенные `.nc` и запускает их вручную. Local Agent и автоматическая передача остаются этапу 9.

Перед изменениями изучи:

- `AGENTS.md`, если он существует;
- `docs/architecture/overview.md`;
- `docs/architecture/modules.md`;
- `docs/architecture/database.md`;
- `docs/architecture/compiler.md`;
- `docs/architecture/plotter.md`;
- `docs/architecture/events.md`;
- `docs/architecture/storage.md`;
- `docs/architecture/risks.md`;
- `docs/business/order-lifecycle.md`;
- `docs/business/production-queue.md`;
- `docs/development/stage-6-compiler-prototype.md`;
- фактический код, migrations, tests, `CompilationResult` и supported-features этапа 6;
- текущее состояние Git и незакоммиченные изменения.

Не дублируй geometry, optimizer, storage, jobs и audit, уже реализованные ранее. Не перезаписывай пользовательские изменения.

## Цель

После этапа администратор должен иметь возможность:

1. Увидеть все оплаченные заказы, готовые к производству.
2. Получить объяснимую очередь с дедлайнами, aging и ручным приоритетом.
3. Создать одно или несколько производственных заданий для заказа.
4. Скомпилировать заказ с конкретной версией подтверждённого профиля плоттера.
5. Получить отдельный `.nc` для каждой страницы и инструмента.
6. Убедиться, что каждая команда находится внутри рабочего поля и allowlist GRBL.
7. Скачать manifest, preview и `.nc`.
8. Пошагово отмечать ручную смену листа/инструмента и статусы выполнения.
9. Зафиксировать завершение, ошибку или перепечатку без потери истории.

## Границы этапа

### Входит

- `ProductionModule`;
- versioned `PlotterProfile`;
- `WorkspacePlacement` и `WorkspaceValidator`;
- production `GCodeGenerator` для подтверждённого GRBL dialect;
- `.nc` по странице и инструменту;
- production manifest и operator instructions;
- оценка длительности;
- очередь с deadline slack, express class, aging и manual rank;
- ручные production runs;
- перепечатка как новое задание/run;
- Telegram admin UI очереди;
- audit, jobs, concurrency, golden и safety tests.

### Не входит

- автоматическая связь backend -> ноутбук/ESP32;
- Serial, WebSocket, Wi-Fi transport;
- streaming G-code;
- получение `ok/error/alarm` от GRBL;
- автоматическое resume после disconnect/power loss;
- remote emergency stop;
- несколько физических плоттеров одновременно;
- автоматическая смена инструмента;
- автоматическая подача бумаги;
- клиентская выдача и DeliveryModule;
- ZIP-архив заказа;
- изменение GRBL `$` settings из сгенерированного NC;
- генерация NC без подтверждённого hardware profile.

## Блокирующие данные от владельца

Production `.nc` запрещён, пока не получены и не проверены на реальном оборудовании:

1. Точная модель/версия ESP32 и GRBL firmware.
2. Полный вывод `$$`.
3. `$100`, `$101`, `$102` — steps/mm.
4. `$110`, `$111`, `$112` — максимальные скорости осей.
5. `$120`, `$121`, `$122` — ускорения.
6. `$130`, `$131`, `$132` — максимальный ход.
7. Единицы, absolute/relative positioning и состояние после reset.
8. Наличие и поведение homing, soft limits и limit switches.
9. Реальный безопасный размер рабочего поля X/Y.
10. Физический origin и направление осей.
11. Способ управления ручкой: ось Z, servo/spindle либо другая прошивка.
12. Подтверждённые `Z_UP`, `Z_DOWN` и безопасная скорость Z.
13. Реальные безопасные скорости рисования и холостого хода.
14. Положение и ориентация каждого поддерживаемого листа в рабочем поле.
15. Безопасные поля/зажимы/запретные зоны.
16. Нужен ли homing перед каждым файлом и выполняет ли его оператор вручную.
17. Порядок инструментов и среднее время ручной смены.
18. Процесс действий при alarm, пропуске шага, порче листа и аварийной остановке.

Заявленные ранее `2000 мм/с` и `700 мм/с` считаются неподтверждёнными. GRBL feed rate обычно задаётся в `мм/мин`; нельзя копировать эти числа в `F` без проверки единиц и реального оборудования.

Если хотя бы один критический параметр неизвестен, реализуй очередь, profile validation и preview, но не создавай artifact со статусом `PRODUCTION_READY_NC`.

## Архитектурные границы

```text
Admin Bot
  -> ProductionApplicationService
       -> Orders payment-read contract
       -> CompilerModule
       -> PlotterProfileService
       -> ProductionQueueService
       -> StorageModule
       -> Jobs/Outbox

Compiler production extension
  -> WorkspacePlacement
  -> WorkspaceValidator
  -> GCodeGenerator
  -> GCodeValidator
  -> ProductionManifestGenerator
```

- `ProductionModule` владеет очередью, заданиями, runs и ручными статусами.
- `CompilerModule` владеет geometry/toolpaths и генерацией производственных artifacts.
- `PlotterProfile` является versioned input компиляции, а не набором глобальных mutable констант.
- `OrdersModule` принимает агрегированный факт production completion через публичный контракт.
- `BotModule` не сортирует очередь и не генерирует G-code.
- `StorageModule` не определяет, можно ли запускать файл.
- `PlotterGatewayModule` не создаётся до этапа 9.

## Предлагаемая структура

Создавай только используемые файлы:

```text
src/modules/
  production/
    production.module.ts
    production-application.service.ts
    production-queue.service.ts
    production-job.service.ts
    production-run.service.ts
    production-state.ts
    production.types.ts
    dto/
    *.spec.ts

  compiler/
    workspace/
      workspace-placement.ts
      workspace-validator.ts
    gcode/
      gcode-generator.ts
      gcode-parser.ts
      gcode-validator.ts
      grbl-dialect.ts
    manifest/
      production-manifest.generator.ts

  plotter-profiles/
    plotter-profiles.module.ts
    plotter-profile.service.ts
    plotter-profile.validation.ts
```

`plotter-profiles` можно оставить внутри `ProductionModule`, если отдельный модуль не даёт реальной пользы. Не создавай отдельный класс на каждую G-code строку.

## 1. PlotterProfile

Профиль описывает конкретную проверенную конфигурацию оборудования:

```text
PlotterProfile
- id
- plotterCode
- version
- status: DRAFT | VERIFIED | RETIRED
- firmwareName
- firmwareVersion
- configuration
- configurationChecksum
- verifiedByUserId: nullable
- verifiedAt: nullable
- createdAt
- updatedAt
```

`configuration` имеет строгую versioned schema:

```text
schemaVersion
units: MM
positioningMode: ABSOLUTE
workspace:
  minXmm
  maxXmm
  minYmm
  maxYmm
  minZmm
  maxZmm
axisDirections
originDescription
homingPolicy
softLimitsEnabled
forbiddenZones[]
penControl:
  mode
  upPositionMm
  downPositionMm
  feedMmPerMinute
feeds:
  rapidMmPerMinute
  drawMmPerMinute
axisLimits:
  maxXFeedMmPerMinute
  maxYFeedMmPerMinute
  maxZFeedMmPerMinute
accelerationSnapshot
stepsPerMmSnapshot
gcode:
  dialect
  decimalPlaces
  allowedCommands
  startupSequence
  shutdownSequence
supportedMediaPlacements[]
```

Требования:

- только `VERIFIED` profile допускает production NC;
- опубликованная/verified версия неизменяема;
- изменение любого параметра создаёт новую version;
- verification требует server-side admin guard и явного подтверждения checklist;
- профиль хранит snapshot настроек, но generator не меняет `$100...$132`;
- secrets в профиле отсутствуют;
- каждый `Compilation` и `ProductionJob` ссылается на точную profile version/checksum;
- retired profile остаётся доступным для истории, но не для новых jobs;
- размеры workspace согласованы с `$130/$131` и физическими измерениями;
- feed rates хранятся с единицами `mm/min` в имени/типе.

## 2. Bootstrap профиля и env

Для одного прототипа разрешено загрузить draft profile из env, как требовал исходный проект:

```env
PLOTTER_PROFILE_BOOTSTRAP_ENABLED=false
PLOTTER_CODE=
PLOTTER_FIRMWARE_NAME=GRBL
PLOTTER_FIRMWARE_VERSION=

PLOTTER_WORKSPACE_MIN_X_MM=0
PLOTTER_WORKSPACE_MAX_X_MM=
PLOTTER_WORKSPACE_MIN_Y_MM=0
PLOTTER_WORKSPACE_MAX_Y_MM=
PLOTTER_WORKSPACE_MIN_Z_MM=
PLOTTER_WORKSPACE_MAX_Z_MM=

PLOTTER_TRAVEL_FEED_MM_PER_MINUTE=
PLOTTER_DRAW_FEED_MM_PER_MINUTE=
PLOTTER_Z_FEED_MM_PER_MINUTE=
PLOTTER_Z_UP_MM=
PLOTTER_Z_DOWN_MM=

PLOTTER_GCODE_DECIMAL_PLACES=3
PLOTTER_HOMING_POLICY=MANUAL
```

Правила:

- env создаёт/сверяет только `DRAFT`, но не автоматически `VERIFIED` profile;
- пустые значения блокируют production readiness;
- повторный bootstrap идемпотентен по checksum;
- изменение env не меняет существующую version;
- фактические values и `$` settings документируются вне Git;
- значения проходят диапазоны и cross-field validation;
- startup не логирует полный hardware profile, если он содержит operationally sensitive data;
- после появления нескольких плоттеров profile управляется в БД/admin UI, а env остаётся bootstrap-only.

В финальном этапе эти переменные должны попасть в owner env checklist только если реально используются реализацией.

## 3. MediaPlacement

Рабочая область плоттера и страница документа — разные координатные системы.

Для каждого поддерживаемого носителя в profile хранится placement:

```text
MediaPlacement
- mediaTypeCode
- paperWidthMm
- paperHeightMm
- orientation
- originXmm
- originYmm
- rotationDegrees: 0 | 90 | 180 | 270
- printableMarginMm
- clampForbiddenZones[]
- isVerified
```

Преобразование (единственная реализация — `workspace-placement.ts`, `placePoint` / `placedRectangle`):

```text
p_rot  = rotate(point, rotationDegrees)   // в системе листа: X вправо, Y вниз
X_mach = originX + axisDirections.x * p_rot.x
Y_mach = originY + axisDirections.y * p_rot.y
```

- `origin` — координата станка **верхнего левого угла листа** (как оператор его кладёт).
- `axisDirections` — в какую сторону растут оси станка относительно листа. Для станка, который ездит только по X+ и Y− от нуля, `axisDirections = { x: 1, y: -1, z: 1 }`: верх листа лежит на `originY`, низ — на `originY − height`. Зеркала нет: «вниз по листу» = движение станка в Y−.
- Прямоугольник листа и печатной области на станке = `[min(origin, origin + dir·size), max(origin, origin + dir·size)]` по каждой оси; так же проверяются границы workspace в `WorkspaceValidator` и в `parsePlotterProfileConfiguration`.
- `axisDirections.z` на геометрию не влияет: `penControl.upPositionMm/downPositionMm` пишутся в координатах станка как есть.
- G-code остаётся `G21 G90` с абсолютными координатами; отрицательные Y — норма. Смена геометрии подняла `GCODE_GENERATOR_VERSION` до `grbl-lines-v2`; при `axisDirections = { x: 1, y: 1 }` вывод совпадает с v1.
- Manifest содержит `axisConvention` (`axisDirections`, `origin: SHEET_TOP_LEFT`, текст «Оси: X+ / Y−, ноль — верхний левый угол листа»).

Требования:

- transformation выражена одной тестируемой матрицей;
- scale по умолчанию 1:1;
- автоматическое уменьшение/растяжение запрещено без явного approved rule;
- после transform повторно вычисляется bounding box каждой точки;
- A3 допускается только с verified placement и сохранённым consent;
- forbidden/clamp zones учитываются для рисуемых и холостых перемещений;
- page placement version входит в production manifest.

## 4. WorkspaceValidator

Validator работает до G-code serialization и после parsing готового NC.

Проверки geometry/toolpath:

- все coordinates finite;
- X/Y/Z внутри inclusive safe bounds с утверждённым tolerance;
- ни один draw/rapid segment не пересекает forbidden zone;
- placement полностью помещается в workspace;
- pen-up/pen-down positions внутри Z limits;
- feed rates положительны и не превышают axis/profile limits;
- первая/последняя операция оставляет перо поднятым;
- tool change происходит только при поднятом пере;
- page/tool metadata совпадает с artifact path/manifest;
- units и positioning mode однозначны.

Проверки parsed NC:

- только allowlisted `G`/`M` commands;
- нет `$` commands, shell/comment directives и неизвестных words;
- запрещены относительные координаты, если profile требует absolute;
- запрещено переключение units;
- arc commands запрещены, если generator выдаёт только lines;
- spindle/coolant commands запрещены, если не используются pen control profile;
- все `F`, `X`, `Y`, `Z` повторно валидируются;
- numeric literals finite и в допустимой precision;
- comments ограничены безопасным ASCII/длиной либо отсутствуют.

Validation failure блокирует `READY_TO_PRINT` и публикацию NC.

## 5. GCode dialect

Генератор поддерживает только минимальный подтверждённый subset GRBL. Предварительный пример не является готовым профилем:

```text
G21                 ; millimeters
G90                 ; absolute positioning
G0 X... Y...        ; pen-up relocation
G1 Z... F...        ; pen control, только если profile mode = Z_AXIS
G1 X... Y... F...   ; drawing
```

До проверки firmware нельзя предполагать поддержку `M6`, servo commands, arcs или canned cycles.

Правила:

- startup/shutdown sequences принадлежат verified profile;
- generator не выдаёт `$H`, `$X`, `$RST`, `$100...` и другие settings/system commands;
- homing выполняется оператором либо будущим agent flow, но не скрыто внутри каждого NC;
- units/positioning mode задаются явно в файле, если profile это требует;
- каждый файл начинается и завершается pen-up safe state;
- feed rate указывается явно в `mm/min` после смены режима, где это необходимо;
- rapid feed не кодируется недопустимым `F` для `G0`, если GRBL его игнорирует;
- no-op/duplicate commands можно удалить только детерминированно;
- negative zero сериализуется как `0`;
- decimal separator всегда `.`;
- scientific notation запрещён;
- newline/encoding фиксированы;
- один input/profile/generator version даёт byte-identical NC.

## 6. Структура NC artifacts

Для каждой непустой пары `(page, tool)` создаётся отдельный файл:

```text
orders/{orderId}/compilations/{compilationId}/nc/
  page-001/
    01-blue.nc
    02-red.nc
    03-pencil.nc
  page-002/
    01-blue.nc
```

Требования:

- порядок файлов соответствует production manifest;
- имя генерируется сервером из безопасного stable tool code;
- исходные пользовательские имена не используются;
- каждый artifact имеет SHA-256, size, line count, page/tool/profile/generator versions;
- пустой layer не создаёт файл;
- preview/toolpath/NC связаны одним compilation manifest;
- signed download URL доступен только администратору и короткоживущий;
- artifact нельзя заменить in-place: новая генерация создаёт новую compilation/version.

## 7. Production manifest

Manifest — источник инструкций оператору:

```text
ProductionManifest
- schemaVersion
- orderPublicId
- productionJobId
- compilationId
- plotterProfileId/version/checksum
- compiler/generator versions
- media placement
- pageSequence[]
- operationSequence[]
- artifact checksums
- expectedTools[]
- estimatedDuration
- safetyWarnings[]
- requiredManualActions[]
- generatedAt
- manifestChecksum
```

`operationSequence` явно сообщает:

- установить страницу/лист;
- установить инструмент;
- проверить origin/homing;
- скачать/проверить checksum;
- выполнить конкретный NC;
- подтвердить завершение;
- сменить инструмент/страницу.

Не вставляй полную Telegram-переписку или платёжные данные.

## 8. GCodeValidator и round-trip

Не доверяй собственному generator. После serialization:

1. Parse NC независимым минимальным parser-ом поддерживаемого subset.
2. Построить semantic command sequence.
3. Повторно проверить state, coordinates, feeds, allowlist и bounds.
4. Сравнить parsed drawing path с исходным toolpath в numeric tolerance.
5. Сверить draw/idle distance и pen transitions.
6. Только после этого отметить artifact `VALIDATED`.

Parser не обязан поддерживать весь G-code. Он должен строго отклонять всё вне используемого subset.

## 9. ProductionJob

Одному заказу могут соответствовать несколько jobs: основное выполнение, перепечатка страницы или полный повтор.

```text
ProductionJob
- id
- publicId
- orderId
- kind: INITIAL | REPRINT_PAGE | REPRINT_FULL
- status
- compilationId: nullable до готовности
- plotterProfileId/version
- requestedDeadline
- serviceClass: STANDARD | EXPRESS
- estimatedDurationSeconds: nullable
- paymentHold
- manualRank: nullable
- manualRankReason: nullable
- queuedAt
- startedAt: nullable
- completedAt: nullable
- cancelledAt: nullable
- version
- createdAt
- updatedAt
```

Состояния:

```text
QUEUED -> COMPILING -> READY_TO_PRINT -> PRINTING -> FINISHED
   |          |              |              |-> FAILED
   |          |-> FAILED     |-> FAILED
   |          `-> CANCELLED  `-> CANCELLED
   `-> CANCELLED
```

Правила:

- job создаётся только для `PAID` заказа без mandatory payment hold;
- переходы условные и идемпотентные;
- `READY_TO_PRINT` требует validated NC и verified profile;
- `PRINTING` устанавливается явным admin action на этапе 7;
- `FINISHED` требует завершения всех обязательных operations;
- `FAILED` хранит безопасный code/reason, но не stack;
- повтор не возвращает старый job назад — создаётся новый reprint job;
- `PRINTING` job автоматически не пересортировывается и не отменяется без явного подтверждения.

## 10. ProductionRun и операции

Для сохранения истории ручного выполнения:

```text
ProductionRun
- id
- productionJobId
- attemptNumber
- status: READY | RUNNING | PAUSED | COMPLETED | FAILED | ABORTED
- startedByUserId
- startedAt
- completedAt: nullable
- failureCode: nullable
- failureNote: nullable

ProductionOperation
- id
- productionRunId
- sequenceNumber
- pageNumber
- toolId
- ncArtifactId
- status: PENDING | READY | RUNNING | COMPLETED | FAILED | SKIPPED
- startedAt: nullable
- completedAt: nullable
- confirmedByUserId: nullable
```

Требования:

- только одна active run для job;
- operation sequence неизменяем после старта run;
- следующая operation не начинается до completion предыдущей;
- смена инструмента/листа требует явного confirmation;
- failure не удаляет выполненные операции;
- reprint создаёт новый job/run с точной причиной и page scope;
- manual status не является доказательством физического GRBL response — это явно отражается в UI/audit.

## 11. Очередь производства

Не используй непрозрачную сумму стоимости, сложности и срочности как единственный score.

Рекомендуемый лексикографический порядок:

1. `manualRank`, если задан администратором.
2. Deadline risk по `slack = deadline - now - estimatedDuration`.
3. Просроченные/negative slack jobs.
4. Оплаченный service class `EXPRESS` перед `STANDARD` в рамках обещанных условий.
5. Aging bucket по времени ожидания.
6. Ограниченный shortest-job tie-breaker внутри одного risk/aging bucket.
7. `queuedAt`.
8. Stable public/internal ID.

Стоимость заказа не должна автоматически вытеснять дешёвые заказы. Сложность влияет на duration, но не повышает приоритет сама по себе.

### Aging

- стандартный job периодически переходит в более высокий aging bucket;
- maximum waiting target настраивается бизнес-правилом;
- aging не перескакивает явный critical deadline без admin review;
- starvation scenarios покрыты тестами.

### Инструментальное batching

Группировка одинаковых инструментов разрешена только как слабый tie-breaker среди jobs одного deadline risk/service/aging класса. Она не может нарушить обещанный срок.

### Пересчёт

Queue recalculation запускается при:

- новой оплате/снятии hold;
- новой compilation estimate;
- изменении deadline;
- finish/failure/cancel job;
- manual rank;
- периодическом aging tick.

Сортировка является read model/вычислением; не переписывай rank всех строк на каждом чтении без необходимости.

## 12. Оценка длительности

После verified profile estimate использует:

```text
drawDistance / drawFeed
+ idleDistance / effectiveTravelFeed
+ penTransitions * measuredPenTransitionSeconds
+ toolChanges * measuredToolChangeSeconds
+ pageChanges * measuredPageChangeSeconds
+ configuredSafetyOverhead
```

Требования:

- feed conversions имеют явные units;
- acceleration/short-segment effect учитывается коэффициентом или поздней калибровкой, а не точной ложной формулой;
- estimate version/profile/calibration date сохраняются;
- confidence показывается администратору;
- после каждого run можно сохранить actual duration для будущей калибровки;
- изменение calibration создаёт новую version и не меняет прошлый estimate;
- client deadline не считается гарантированным без утверждённой capacity policy.

## 13. Создание job после оплаты

После `PaymentConfirmed` не запускай физическое производство автоматически.

Рекомендуемый flow:

1. Outbox handler проверяет, что все mandatory obligations оплачены.
2. Создаёт один `ProductionJob(QUEUED)` с idempotency key `initial:{orderId}`.
3. Фиксирует deadline/service class snapshot.
4. Создаёт compilation job либо привязывает подходящий validated result.
5. После successful NC validation переводит job в `READY_TO_PRINT`.
6. Уведомляет администратора.

Если этап 6 compilation существовал без verified profile, production создаёт новую compilation с profile input, а не дописывает старый результат in-place.

## 14. Состояние заказа

Рекомендуемые агрегированные переходы:

```text
PAID -> QUEUED            # initial production job создан
QUEUED -> IN_PRODUCTION   # production run начат
IN_PRODUCTION -> READY    # все обязательные production jobs завершены
```

Правила:

- `PAID` с payment hold не переходит в `QUEUED`;
- compile failure не делает order `CANCELLED`;
- reprint после `READY` может временно иметь active production job, но история готовности не стирается;
- order становится `READY` только после всех обязательных jobs, не после одного NC файла;
- order не становится `COMPLETED` до Delivery этапа;
- каждый переход транзакционно пишет `OrderEvent` и outbox.

## 15. Telegram admin UI

Раздел «Производство»:

- очередь с position, order public ID, deadline, slack/risk, service class, waiting age, estimate и status;
- карточка job;
- warnings/profile/compiler versions;
- preview;
- manifest;
- download NC;
- задать/снять manual rank с обязательной причиной;
- запустить run;
- подтвердить установку страницы/инструмента;
- отметить operation completed/failed;
- завершить/прервать run;
- создать reprint page/full с причиной;
- пересчитать очередь.

Безопасность:

- все actions защищены admin guard;
- callback не содержит filesystem/storage path или произвольную команду;
- перед `START PRINTING`, `FINISH`, `ABORT`, `REPRINT` — confirmation screen;
- stale callback/version возвращает conflict и обновлённую карточку;
- signed NC URL создаётся после server-side authorization;
- клиент не получает NC;
- manual rank не меняется скрытой кнопкой без audit.

## 16. Operator safety flow

Перед началом run администратор подтверждает checklist:

- выбран правильный verified plotter profile;
- лист/тетрадь закреплены по placement;
- clamps не пересекают path;
- origin/homing выполнены согласно profile;
- установлен нужный инструмент;
- перо поднято;
- preview проверен;
- NC checksum совпадает;
- emergency stop доступен.

Backend не может доказать физическое выполнение этих действий на этапе 7, поэтому сохраняет manual confirmation с actor/time/profile/run.

Не создавай кнопку «начать» без checklist acknowledgement.

## 17. Ошибки и восстановление

Стабильные failure codes:

```text
COMPILATION_FAILED
UNVERIFIED_PLOTTER_PROFILE
UNSUPPORTED_MEDIA_PLACEMENT
WORKSPACE_OUT_OF_BOUNDS
FORBIDDEN_ZONE_INTERSECTION
UNSUPPORTED_GCODE_COMMAND
GCODE_ROUND_TRIP_MISMATCH
ARTIFACT_CHECKSUM_MISMATCH
OPERATOR_ABORTED
PAPER_DAMAGED
TOOL_FAILURE
PLOTTER_ALARM_REPORTED_MANUALLY
OTHER
```

На этапе ручного запуска:

- backend не пытается автоматически resume с середины NC;
- ошибка operation ставит run/job в `FAILED` или `PAUSED` по утверждённому правилу;
- повреждённая страница создаёт reprint page job;
- уже выполненные страницы не удаляются из истории;
- новая compilation обязательна, если geometry/profile изменились;
- повторное скачивание того же validated artifact не создаёт новую версию;
- artifact checksum mismatch блокирует run.

## 18. Конкуренция и идемпотентность

Обязательные сценарии:

- повторный `PaymentConfirmed` создаёт один initial production job;
- два compile workers не создают разные NC для одной compilation;
- два admin start callbacks создают одну active run;
- concurrent start/cancel даёт один допустимый переход;
- stale manual rank update не перезаписывает новое значение;
- поздний compilation job не переводит cancelled/replaced production job в ready;
- два finish callbacks создают одно `ProductionCompleted` событие;
- reprint callback создаёт один job по idempotency key;
- profile retirement во время active run не изменяет его snapshot;
- новые profile/config versions не меняют существующие artifacts;
- очередь стабильно сортируется при одинаковых данных.

Используй DB constraints, optimistic version и conditional updates. Process-local mutex недостаточен.

## 19. Безопасность NC/G-code

- Generator работает только с internal typed toolpath, не пользовательским G-code.
- Пользователь не может загрузить или отредактировать NC.
- Comments не содержат document text, filename, Telegram data и secrets.
- Generator не принимает raw startup/shutdown commands из Telegram/admin text.
- Profile commands проходят allowlist schema при публикации profile.
- Парсер отклоняет unknown words/commands.
- Любой выход за workspace блокирует artifact.
- Feed/Z/profile values проверяются независимо до и после serialization.
- NC bucket private; download только admin.
- Signed URLs имеют короткий TTL.
- Hash сверяется перед manual execution.
- Audit хранит artifact/profile checksum.
- Никаких shell invocations для генерации NC.
- Numeric formatting locale-independent.
- Размер, число строк и commands имеют limits.

## 20. Golden G-code tests

Создай минимальные fixtures:

- одна линия;
- несколько reversible strokes;
- несколько инструментов;
- несколько страниц;
- boundary coordinates точно min/max;
- coordinate чуть за X/Y/Z limit;
- forbidden zone crossing;
- empty tool layer;
- pen state violation;
- unsupported command;
- relative mode/unit switch injection;
- negative zero/decimal precision;
- oversized feed;
- A4 placement;
- A3 unsupported/verified placement;
- page rotation 0/90/180/270;
- checksum mismatch;
- tool change sequence.

Golden `.nc` должен быть byte-identical для зафиксированного input/profile/generator version. Изменение golden требует review, а не автоматического overwrite.

## 21. Unit tests

### Placement/workspace

- матрицы rotation/translation;
- bounds inclusive/tolerance;
- forbidden zones для points и segments;
- page полностью входит в workspace;
- negative/NaN/Infinity отклоняются;
- Z/feed limits;
- verified placement/profile required.

### G-code

- startup/shutdown safe state;
- правильные units/absolute mode;
- pen up/down sequence;
- feed serialization `mm/min`;
- decimal precision и negative zero;
- deterministic bytes/checksum;
- allowlist;
- parser round-trip;
- geometry/distance equivalence;
- final pen up;
- нет `$`, unsupported `M/G`, scientific notation.

### Queue

- negative slack выше positive slack;
- express внутри допустимого класса;
- aging предотвращает starvation;
- manual rank с reason;
- стоимость/сложность не повышают priority напрямую;
- tool batching только tie-breaker;
- stable ordering;
- started job не меняет позицию;
- payment hold исключает readiness.

### State machines

- `ProductionJob/Run/Operation` transitions;
- reprint создаёт новый job;
- finish требует completed operations;
- order `READY` только после всех mandatory jobs;
- повтор actions идемпотентен.

## 22. Property/invariant tests

- Любой валидный finite toolpath после placement остаётся finite.
- G-code parse round-trip сохраняет draw geometry в tolerance.
- Parsed coordinate никогда не выходит за validated workspace.
- Generator не создаёт command вне allowlist.
- Draw distance до/после serialization сохраняется.
- Каждый NC заканчивается pen-up state.
- Queue ordering транзитивен, стабилен и детерминирован.
- Увеличение waiting age не ухудшает aging priority.
- Retired/new profile не меняет checksum старого artifact.

Используй ограниченные генераторы и фиксированный seed.

## 23. Integration tests

- migrations на чистой PostgreSQL;
- verified profile immutable;
- только одна active version для новых jobs;
- production job/outbox атомарны после payment event;
- compile/NC jobs переживают restart;
- два worker-а не публикуют разные artifacts;
- artifacts/checksums/manifest восстанавливаются из DB + storage;
- active run unique;
- conditional transitions защищают start/finish/cancel;
- manual rank audit;
- reprint history;
- order state aggregate transitions;
- cleanup не удаляет artifacts active/unfinished run;
- signed download authorization.

## 24. E2E tests

С fake Telegram/storage и verified test profile:

- paid order попадает в queue;
- unpaid/payment-hold order не попадает;
- admin видит объяснимый порядок;
- client не открывает production menu/NC;
- compile создаёт NC по page/tool;
- invalid workspace блокирует ready status;
- admin скачивает manifest/NC;
- checklist обязателен перед start;
- operations проходят последовательно;
- finish переводит order в `READY`;
- failure создаёт историю и reprint flow;
- повторные callbacks не дублируют run/events;
- смена profile создаёт новую compilation, старый artifact не меняется;
- backend не пытается открыть Serial/WebSocket/ESP32 connection.

## 25. Hardware acceptance tests

Production readiness нельзя подтвердить только unit-тестами.

На реальном плоттере и расходном листе выполнить под наблюдением оператора:

1. Проверка homing/origin без пера на бумаге.
2. Перемещение к четырём безопасным углам workspace.
3. Тест pen up/down на малой скорости.
4. Квадрат известного размера и измерение масштаба X/Y.
5. Линии с несколькими безопасными feeds.
6. Тест границ printable placement.
7. Несколько коротких strokes с pen lifts.
8. Две ручные смены инструмента.
9. Остановка/abort оператором.
10. Проверка, что файл заканчивается с поднятым пером.

Для каждого теста сохранить:

- profile version/checksum;
- NC checksum;
- фактический результат/измерения;
- безопасные скорости;
- обнаруженные отклонения;
- reviewer и timestamp.

Только после успешного acceptance profile переводится в `VERIFIED`.

## 26. Производительность и лимиты

Измерь:

- G-code generation/validation time;
- line count и size по representative documents;
- queue recalculation time;
- memory при большом toolpath;
- storage upload/download;
- compilation + NC end-to-end duration.

Установи limits:

```env
PRODUCTION_WORKER_ENABLED=true
PRODUCTION_WORKER_CONCURRENCY=1
GCODE_MAX_LINES=
GCODE_MAX_FILE_SIZE_BYTES=
GCODE_GENERATION_TIMEOUT_MS=
PRODUCTION_SIGNED_URL_TTL_SECONDS=
```

Concurrency по умолчанию 1 до измерений Railway и пока физический плоттер один.

## 27. Документация

После реализации обнови:

- `docs/architecture/compiler.md`;
- `docs/architecture/plotter.md`;
- `docs/architecture/modules.md`;
- `docs/architecture/database.md`;
- `docs/architecture/events.md`;
- `docs/business/production-queue.md`;
- `docs/business/order-lifecycle.md`;
- `docs/development/environment.md`;
- `docs/development/testing.md`;
- `docs/development/implementation-status.md`;
- ADR для versioned plotter profile;
- ADR для supported GRBL/G-code subset;
- hardware acceptance report без секретов;
- operator runbook запуска/abort/reprint.

Не документируй неподтверждённые параметры как безопасные production values.

## 28. Проверка перед завершением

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

- golden NC suite;
- G-code parser round-trip/invariant suite;
- workspace/forbidden-zone property tests;
- queue starvation/ordering suite;
- PostgreSQL concurrency tests;
- storage artifact/checksum tests;
- migration from clean database;
- secret scan;
- hardware acceptance checklist на реальном плоттере.

Если hardware acceptance не выполнен, этап можно пометить как `implemented, blocked for production`, но нельзя считать production NC готовым.

## Критерии завершения

Этап завершён для production, только если:

1. Реальный hardware profile собран, проверен и versioned как `VERIFIED`.
2. Page placement корректно преобразует geometry в machine coordinates.
3. WorkspaceValidator проверяет bounds, forbidden zones, Z и feeds до и после serialization.
4. GCodeGenerator использует только подтверждённый GRBL subset и не меняет firmware settings.
5. Каждый `.nc` детерминирован, byte-stable, имеет checksum и проходит независимый parser round-trip.
6. `.nc` разделены по странице и инструменту, а manifest задаёт ручную последовательность.
7. Production job создаётся один раз только для оплаченного заказа без hold.
8. Очередь объяснима, учитывает deadline/slack, service class и aging без starvation.
9. Manual rank, run, operations, failure и reprint полностью аудируются.
10. Order переходит `PAID -> QUEUED -> IN_PRODUCTION -> READY` только по корректным prerequisites.
11. Клиент не получает доступ к NC/admin actions.
12. Unit, property, golden, PostgreSQL, storage, e2e и hardware acceptance tests проходят.
13. Backend не подключается к ESP32/GRBL автоматически.
14. Документация и operator runbook соответствуют реальному оборудованию.

Если пункты 1 или 12 hardware-части не выполнены, production generation остаётся заблокированной независимо от успешных software tests.

## Формат итогового отчёта

После реализации сообщи только:

- какие модули, migrations, profile/manifest форматы добавлены;
- какой GRBL subset и hardware profile подтверждены;
- какие `.nc` artifacts генерируются;
- результаты workspace, round-trip, queue и hardware tests;
- фактические безопасные скорости и units после измерений;
- что заблокировано;
- какие решения нужны перед этапом 8.

После этого остановись и не начинай Archive/Delivery или PlotterGateway без явного разрешения.

## Официальные источники

- [GRBL repository and documentation](https://github.com/gnea/grbl)
- [LinuxCNC G-code overview](https://linuxcnc.org/docs/stable/html/gcode/overview.html)
- [NIST RS274/NGC specification](https://www.nist.gov/publications/nist-rs274ngc-interpreter-version-3)
- [PostgreSQL transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
