# Этап 6 — прототип CompilerModule

## Роль

Ты работаешь как Senior/Staff Engineer с опытом TypeScript, обработки OOXML, вычислительной геометрии, векторной графики и CNC toolpaths.

Реализуй технический вертикальный срез компилятора:

```text
проверенный DOCX
-> immutable CompilationInput
-> NormalizedDocument
-> PageLayout
-> рукописные векторные слои
-> Toolpath
-> оптимизация холостых перемещений
-> безопасный SVG preview
-> CompilationResult и статистика
```

На этом этапе не генерируй production `.nc`/G-code и не отправляй команды плоттеру. Параметры GRBL, реальные скорости, рабочее поле и способ управления Z ещё должны быть подтверждены на оборудовании.

Перед изменениями изучи:

- `AGENTS.md`, если он существует;
- `docs/architecture/overview.md`;
- `docs/architecture/modules.md`;
- `docs/architecture/database.md`;
- `docs/architecture/compiler.md`;
- `docs/architecture/storage.md`;
- `docs/architecture/events.md`;
- `docs/architecture/plotter.md`;
- `docs/architecture/risks.md`;
- `docs/business/order-lifecycle.md`;
- `docs/development/testing.md`;
- `docs/development/stage-3-orders-docx.md`;
- `docs/development/stage-4-pricing-invoices.md`;
- `docs/development/stage-5-payments.md`;
- фактический код, migrations и тесты предыдущих этапов;
- текущее состояние Git и незакоммиченные изменения.

Не дублируй DOCX validation, storage и page rendering, уже реализованные в `DocumentProcessingModule`. Не перезаписывай пользовательские изменения.

## Цель

Этап должен доказать, что система способна детерминированно преобразовать поддерживаемый фрагмент реального DOCX в визуально проверяемую рукописную геометрию и измеримые траектории.

После этапа администратор должен иметь возможность для оплаченного тестового заказа:

1. Запустить компиляцию вручную.
2. Получить версионированный `CompilationResult`.
3. Открыть SVG preview по страницам и инструментам.
4. Увидеть неподдерживаемые элементы и предупреждения.
5. Сравнить длину холостого пути до и после оптимизации.
6. Проверить количество страниц, strokes, подъёмов пера, смен инструментов и предварительную оценку времени.
7. Повторить компиляцию с теми же inputs и получить тот же результат/checksum.

## Границы этапа

### Входит

- `CompilerModule`;
- immutable `CompilationInput`;
- versioned intermediate representation;
- базовая поддержка текста, абзацев, заголовков и явных page breaks;
- preset handwriting asset для прототипа;
- page layout в миллиметрах;
- перенос строк и базовые интервалы;
- разбиение по страницам, категориям и инструментам;
- vector strokes;
- toolpath generation;
- геометрически безопасная оптимизация маршрута;
- SVG preview;
- compilation artifacts в object storage;
- статистика и warnings/errors;
- асинхронный compilation job;
- golden, property и integration tests.

### Не входит

- production G-code/NC;
- GRBL dialect и команды Z;
- связь с ESP32/плоттером;
- автоматический запуск производства;
- полный редактор пользовательского почерка;
- OCR;
- сложная векторизация фотографий;
- поддержка всех возможностей Microsoft Word;
- формулы, SmartArt, charts, embedded OLE и macros;
- идеальная поддержка сложных таблиц;
- физическая калибровка масштаба;
- автоматическое исправление неподдерживаемого документа;
- изменение цены или платежа по результату компиляции без отдельного surcharge flow.

## Блокирующие решения владельца

До production-использования необходимо утвердить:

1. Минимальный набор поддерживаемых символов: кириллица, латиница, цифры, пунктуация, математические знаки.
2. Первый эталонный preset handwriting asset.
3. Реальные размеры символов, межбуквенные и межстрочные интервалы.
4. Значение требования «ширина строки около 1 см или две клетки»: вероятно, речь идёт не о ширине всей строки, а о размере/шаге символов — нужно уточнение.
5. Размеры и поля A4/тетрадного листа для первого прототипа.
6. Допустимое поведение при отсутствующем glyph: ошибка, fallback или placeholder. Рекомендуется блокирующая ошибка.
7. Правила преобразования bold, underline и цветного текста в категории/слои.
8. Нужно ли сохранять курсив как наклон геометрии либо как обычный glyph variant.
9. Как обрабатывать таблицы и изображения в первом поддерживаемом наборе.
10. Требуется ли обязательное admin approval preview перед будущей генерацией NC. Рекомендуется: да.
11. Допустимая геометрическая погрешность и числовая точность в миллиметрах.
12. Верхние лимиты страниц, символов, strokes и времени компиляции.

Не маскируй отсутствующее решение молчаливым fallback. Unsupported input должен завершаться стабильным warning/error code.

## Архитектурные границы

```text
Admin Bot / future ProductionModule
  -> CompilationApplicationService
       -> Orders read contract
       -> DocumentProcessing read contract
       -> Handwriting asset read contract
       -> StorageModule
       -> Compilation job

Compilation job
  -> InputBuilder
  -> DocumentNormalizer
  -> PageLayoutEngine
  -> HandwritingEngine
  -> LayerResolver
  -> ToolpathGenerator
  -> PathOptimizer
  -> PreviewGenerator
  -> ArtifactStorage
```

- Compiler не знает Telegram DTO.
- Compiler не читает текущие цены и не изменяет invoice/payment.
- Compiler получает snapshot выбора инструментов и почерка, а не изменяемые catalog records без версий.
- Compiler не выполняет прямые запросы к внутренним таблицам Orders/Storage; использует публичные read contracts.
- Чистые геометрические этапы не зависят от NestJS, Prisma, сети и filesystem.
- Infrastructure orchestration отделена от algorithms, но не создавай интерфейс на каждую небольшую функцию.

## Предлагаемая структура

Создавай только реально используемые файлы:

```text
src/modules/compiler/
  compiler.module.ts
  compilation-application.service.ts
  compilation-worker.service.ts
  compilation.types.ts
  compilation-errors.ts

  input/
    compilation-input.builder.ts

  document/
    normalized-document.ts
    document-normalizer.ts

  layout/
    page-layout.engine.ts
    layout.types.ts

  handwriting/
    handwriting-engine.ts
    handwriting-asset.types.ts

  geometry/
    geometry.types.ts
    geometry-validation.ts

  toolpath/
    toolpath-generator.ts
    path-optimizer.ts
    toolpath-statistics.ts

  preview/
    svg-preview.generator.ts

  *.spec.ts

test/fixtures/compiler/
```

Если несколько соседних файлов содержат только по одной простой функции, объедини их. Алгоритмический код должен оставаться framework-independent и тестироваться без поднятия NestJS.

## 1. CompilationInput

Компиляция никогда не читает «текущее состояние» по мере выполнения. Перед постановкой job создаётся immutable input snapshot:

```text
CompilationInput
- schemaVersion
- compilationId
- orderId
- orderVersion
- sourceFileId
- sourceSha256
- documentAnalysisId
- documentAnalysisVersion
- parserVersion
- rendererName/version
- pageCount
- paper/layout settings
- content categories
- handwritingProfileId
- handwritingAssetId/version/sha256
- tool selections by category
- requested density/size settings
- compilerConfigurationVersion
- createdAt
```

Требования:

- source file и handwriting assets проверяются по SHA-256 перед работой;
- все ссылки относятся к существующим versioned records;
- изменение заказа, DOCX, анализа, почерка или инструментов требует новой compilation;
- input snapshot после запуска не редактируется;
- JSON schema/version валидируется перед каждым job;
- unknown fields отклоняются либо явно мигрируются поддерживаемой функцией;
- snapshot не содержит секретов, Telegram profile и pricing/payment data.

## 2. Состояния компиляции

```text
QUEUED -> RUNNING -> COMPLETED
                   `-> FAILED
QUEUED -> CANCELLED
FAILED -> новая Compilation, не возврат старой записи в QUEUED
```

Допустимо добавить `COMPLETED_WITH_WARNINGS`, если warnings действительно не блокируют preview. Не смешивай status job и production status.

Модель:

```text
Compilation
- id
- orderId
- sourceFileId
- documentAnalysisId
- status
- inputSnapshot
- inputChecksum
- compilerVersion
- configurationVersion
- startedAt
- completedAt
- statistics: nullable
- warnings: nullable
- failureCode: nullable
- failureDetails: nullable, безопасные и ограниченные
- createdAt
- updatedAt
```

Повторный request с тем же idempotency key не создаёт вторую активную compilation. Допускается reuse завершённого результата по input checksum только если compiler/config versions совпадают и это явно реализовано без усложнения.

## 3. CompilationArtifact

```text
CompilationArtifact
- id
- compilationId
- kind: NORMALIZED_DOCUMENT | PAGE_LAYOUT | VECTOR_LAYER | TOOLPATH | SVG_PREVIEW | MANIFEST
- pageNumber: nullable
- toolId: nullable
- storageKey
- sha256
- sizeBytes
- mediaType
- schemaVersion
- createdAt
```

Требования:

- binaries/large JSON не хранятся в PostgreSQL;
- object key генерируется сервером;
- artifacts приватны;
- preview выдаётся только владельцу заказа или администратору;
- signed URL короткоживущий;
- artifact checksum проверяется при повторном чтении;
- failed compilation не публикует частичный результат как completed;
- временные artifacts удаляются либо маркируются cleanup policy;
- manifest перечисляет все artifacts/checksums/versions.

## 4. NormalizedDocument

Не парси DOCX заново несколькими несовместимыми способами. Переиспользуй безопасный OOXML parser этапа 3 либо вынеси общий parser contract без циклической зависимости.

Версионированная нормализованная модель должна быть независима от Word XML:

```text
NormalizedDocument
- schemaVersion
- sourceSha256
- sections[]

Section
- paperSizeMm
- orientation
- marginsMm
- blocks[]

Block
- paragraph | heading | explicitPageBreak | simpleTable | imagePlaceholder

TextRun
- text
- category
- bold
- italic
- underline
- color
- sourceReference
```

Требования:

- text normalizes Unicode предсказуемым утверждённым способом;
- управляющие/невидимые символы обрабатываются явно;
- tabs, non-breaking spaces, soft hyphens и line breaks имеют тесты;
- sourceReference позволяет связать warning с блоком, но не раскрывается клиенту как raw XML;
- неизвестный OOXML элемент не игнорируется молча;
- macros/OLE/external entities не исполняются;
- полный raw XML не копируется в результат.

Поддерживаемый subset этапа 6 должен быть документирован. Если таблицы/изображения ещё не поддерживаются, они создают блокирующий error либо явный placeholder только в preview по решению владельца.

## 5. Координаты и единицы

Вся внутренняя геометрия использует миллиметры и правую декартову систему страницы:

```text
origin: верхний левый угол printable page area
X: вправо
Y: вниз в layout/preview model
```

Преобразование в координаты конкретного плоттера выполняется позднее отдельным adapter-ом, потому что GRBL origin/axes ещё не подтверждены.

Требования:

- тип `Millimeters` или явное соглашение не допускает смешивания px/pt/mm;
- DOCX twips/EMU/points конвертируются в одном месте;
- rounding выполняется только на boundary serialization;
- внутренние вычисления используют достаточную precision;
- `NaN`, `Infinity`, отрицательные размеры и zero-length invalid geometry отклоняются;
- printable bounds отличаются от будущего plotter workspace.

## 6. PageLayoutEngine

Layout принимает `NormalizedDocument`, бумагу, поля, handwriting metrics и density settings.

Минимальная поддержка:

- paragraph order;
- headings;
- explicit line/page breaks;
- left alignment;
- word wrapping;
- paragraph spacing;
- line height;
- page overflow;
- несколько sections только если размеры поддерживаются;
- сохранение категорий текста.

Не пытайся полностью повторить Word layout. Целевой layout — рукописная версия по утверждённым правилам сервиса. При этом page count/preview должны быть показаны клиенту до production и не расходиться с результатом компиляции.

Правила:

- ни один glyph/stroke не выходит за printable bounds;
- слишком длинное слово имеет утверждённую стратегию переноса или блокирующую ошибку;
- пустой paragraph сохраняет вертикальный интервал по правилам;
- переполнение создаёт новую страницу;
- A3 используется только при подтверждённом analysis/consent;
- unsupported paper size блокирует compilation;
- layout детерминирован и не зависит от системных locale/fonts/timezone.

## 7. Handwriting asset format

Для прототипа используй один versioned preset handwriting asset. Не подменяй его системным TTF, если целевой формат должен хранить реальные strokes.

Предварительная структура:

```text
HandwritingAsset
- schemaVersion
- unitsPerEm
- ascent/descent
- defaultAdvance
- glyphs

Glyph
- unicodeSequence
- advanceWidth
- boundingBox
- anchors: optional
- variants[]

GlyphVariant
- id
- strokes[]

Stroke
- points[]: x, y
- closed: boolean
```

Требования:

- asset проходит schema validation и геометрические лимиты;
- glyph lookup работает по Unicode code point/sequence, не UTF-16 char;
- отсутствующий обязательный glyph создаёт `MISSING_GLYPH`, если fallback не утверждён;
- выбор variant детерминирован seed-ом из compilation input;
- один input всегда выбирает те же варианты;
- asset version/checksum входит в compilation input/result;
- coordinates масштабируются без изменения исходного asset;
- нулевые/дублирующиеся points нормализуются только документированным алгоритмом.

Не реализуй редактор индивидуального почерка. Допустим import заранее подготовленного тестового JSON/SVG asset через администраторскую offline-команду с validation.

## 8. TextToVector / HandwritingEngine

Движок:

1. Находит glyph/variant.
2. Применяет scale, advance, baseline и spacing.
3. Преобразует локальные strokes в page coordinates.
4. Сохраняет source order/category/tool/dependency metadata.
5. Проверяет bounding boxes.

Bold/italic/underline не должны автоматически менять геометрию без утверждённого правила:

- italic можно сохранить как category metadata либо использовать отдельный glyph variant;
- underline — отдельный stroke в том же или утверждённом tool layer;
- bold не рисуется повторным смещённым проходом без физического теста;
- color влияет на category/tool mapping, а не на SVG CSS как источник истины.

Любое временно неподдерживаемое форматирование отражается warning-ом в preview/manifest.

## 9. LayerResolver

Геометрия группируется:

```text
page
  -> dependency layer
    -> tool
      -> ordered/unordered stroke group
```

Требования:

- tool берётся из snapshot выбора заказа;
- отсутствующий tool mapping блокирует compilation;
- страницы никогда не смешиваются;
- dependency layers не переставляются оптимизатором;
- элементы с обязательным визуальным порядком маркируются явно;
- ручная смена инструмента отражается в manifest;
- пустой tool layer не создаёт artifact и смену инструмента.

Стратегия порядка инструментов в пределах страницы должна быть детерминированной и настраиваемой versioned configuration, а не зависеть от порядка строк в БД.

## 10. Геометрическая модель

Минимальные примитивы:

```text
Point { xMm, yMm }
Polyline { points[], reversible, closed, sourceId }
StrokeGroup { strokes[], dependencyKey, toolId, pageNumber }
BoundingBox
```

На этапе 6 предпочитай polylines. Bézier curves допускаются только если существующий handwriting format действительно их требует; тогда flattening tolerance фиксируется в config/version и тестах.

Инварианты:

- минимум две различные точки для drawable open polyline;
- coordinates finite;
- geometry остаётся внутри printable page bounds;
- порядок points внутри stroke не меняется, кроме полного reversal разрешённого stroke;
- closed stroke reversal разрешён только при сохранении визуального результата;
- sourceId и category сохраняются после каждого преобразования.

## 11. ToolpathGenerator

Toolpath — platform-neutral последовательность действий, не G-code:

```text
MoveRapid(x, y)       # pen up
PenDown
MoveDraw(x, y)
PenUp
PauseForToolChange(toolId)
PageBoundary(pageNumber)
```

Предпочтительно хранить более структурированную модель strokes + transitions, а команды сериализовать только для preview/statistics. Не привязывай `PenDown` к `Z=-2` на этом этапе.

Генератор:

- начинает каждый stroke с pen-up relocation;
- не рисует rapid move;
- завершает layer/page с pen up;
- создаёт tool-change pause только между непустыми tool layers;
- сохраняет page/tool/dependency metadata;
- валидирует state machine: нельзя рисовать до `PenDown`, менять tool при опущенном пере и завершать с неизвестным состоянием.

## 12. PathOptimizer

### Цель

Минимизировать суммарную длину `pen-up` перемещений, не меняя внешний вид и обязательный порядок.

### Разрешённые преобразования

- перестановка независимых strokes внутри одного `(page, dependency layer, tool)`;
- reversal открытого stroke с `reversible=true`;
- выбор начальной точки closed stroke только если это не меняет semantics;
- объединение strokes только если конец и начало совпадают в пределах утверждённого tolerance и объединение не добавляет рисуемый сегмент.

### Запрещено

- смешивать страницы и инструменты;
- нарушать dependency order;
- менять points/форму stroke ради короткого маршрута;
- соединять раздельные strokes линией с опущенным пером;
- удалять stroke;
- менять scale/position;
- использовать недетерминированный random без seed.

### Рекомендуемый алгоритм прототипа

1. Построить корректный baseline order.
2. Для каждой независимой группы выбрать стабильный nearest-neighbor маршрут с учётом двух концов reversible strokes.
3. Выполнить ограниченный deterministic 2-opt/local search.
4. Прервать оптимизацию по operation/time budget.
5. Принять результат только если geometry invariants сохранены и idle distance не увеличилась.

Точный TSP не нужен. Не добавляй тяжёлый solver без измеренной необходимости.

### Обязательная статистика

```text
strokeCount
drawDistanceMm
idleDistanceBeforeMm
idleDistanceAfterMm
idleReductionMm
idleReductionPercent
penDownCount
penUpCount
toolChangeCount
pageCount
optimizationDurationMs
```

Если оптимизация не улучшила результат, сохранить baseline и честную нулевую разницу.

## 13. Предварительная оценка времени

До подтверждения оборудования estimate является только моделью, не обещанием клиенту.

```text
estimatedSeconds =
  drawDistance / configuredSimulationDrawSpeed
  + idleDistance / configuredSimulationTravelSpeed
  + penLiftCount * simulatedPenLiftSeconds
  + toolChangeCount * simulatedToolChangeSeconds
  + fixedPageHandlingSeconds
```

Параметры называются `SIMULATION_*`, хранятся в versioned compiler configuration и явно маркируются неподтверждёнными. Не использовать заявленные 2000/700 мм/с как production facts.

Estimate содержит confidence/assumptions и не используется для гарантии deadline до hardware calibration.

## 14. SVG Preview

Preview должен позволить визуально проверить результат, но не быть источником production geometry.

Требования:

- отдельный SVG на страницу либо один manifest с page artifacts;
- реальные размеры `width/height/viewBox` соответствуют mm model;
- разные инструменты отображаются различимыми preview colors, но source of truth — `toolId` metadata;
- printable bounds и optional margin overlay;
- опциональное отображение pen-up moves отдельным отключаемым слоем для администратора;
- никакого JavaScript, external URL, foreignObject, embedded HTML или user-controlled CSS;
- XML-escaping всех labels;
- лимиты elements/points/file size;
- deterministic attribute/order/number formatting;
- checksum стабилен для одинакового input/version;
- клиентский preview не раскрывает internal storage keys и source paths.

Preview generator не должен повторно вычислять layout или менять toolpath.

## 15. CompilationResult

```text
CompilationResult
- schemaVersion
- compilationId
- inputChecksum
- compilerVersion
- configurationVersion
- sourceFileId/sourceSha256
- documentAnalysisId
- handwritingAssetVersion/sha256
- pageCount
- pages[]
- tools[]
- artifacts[]
- statistics
- estimate
- validation
- warnings[]
- errors[]
- manifestChecksum
- completedAt
```

Каждый artifact содержит `kind`, page/tool, media type, size, checksum и private storage reference. Public URL в result не хранить.

Warning/error имеют стабильный code, severity, sourceReference и безопасные параметры. Stack trace/raw XML не включаются.

## 16. Валидация результата

Перед `COMPLETED` обязательно проверить:

- page count согласован с layout output;
- все glyph и tool mappings разрешены;
- geometry finite и внутри page printable bounds;
- ни один stroke не потерян и не продублирован;
- geometry fingerprint до/после оптимизации совпадает с учётом разрешённого reversal/order;
- draw distance до/после одинакова в пределах tolerance;
- idle distance after <= before;
- state machine toolpath корректна;
- artifacts/checksums существуют в storage;
- manifest перечисляет все опубликованные artifacts;
- production G-code/NC отсутствует.

Если любой hard invariant нарушен, compilation становится `FAILED`, частичные artifacts не публикуются как валидный результат.

## 17. Асинхронная обработка

Используй существующий PostgreSQL-backed job/outbox механизм.

Job `COMPILE_DOCUMENT`:

- создаётся атомарно с `Compilation(QUEUED)`;
- имеет idempotency key;
- lease не допускает два worker-а для одной compilation;
- проверяет input checksum перед запуском;
- heartbeat/lease продлевается для долгой операции;
- timeout и memory/file limits конфигурируются;
- permanent input error не повторяется;
- transient storage/process error имеет ограниченные retries;
- late worker не перезаписывает cancelled/replaced compilation;
- completion event и notification создаются после атомарной фиксации результата;
- restart не теряет job.

Не держи одну DB transaction на протяжении всей компиляции. Фиксируй state transitions короткими транзакциями.

## 18. Запуск из Telegram

На этапе 6 compilation запускает только администратор для:

- оплаченного заказа без payment hold;
- текущего completed document analysis;
- утверждённых tool selections;
- активного versioned handwriting asset;
- поддерживаемого document subset.

Минимальные действия:

- «Запустить тестовую компиляцию»;
- показать status/progress stage без ложного процента;
- показать summary;
- открыть preview;
- показать warnings/errors;
- повторить как новую compilation после изменения config/input.

Клиенту можно отправить preview только после отдельного решения владельца. На этапе 6 достаточно admin review.

Повторный callback не создаёт дублирующий active job.

## 19. Конфигурация

Добавь только реально используемые технические параметры:

```env
COMPILER_WORKER_ENABLED=true
COMPILER_WORKER_CONCURRENCY=1
COMPILER_JOB_TIMEOUT_MS=
COMPILER_MAX_PAGES=
COMPILER_MAX_CHARACTERS=
COMPILER_MAX_STROKES=
COMPILER_MAX_POINTS=
COMPILER_MAX_ARTIFACT_SIZE_BYTES=
COMPILER_TEMP_DIRECTORY=
```

Алгоритмические правила, влияющие на результат, не должны меняться молча через env. Создай versioned `CompilerConfiguration`:

```text
schemaVersion
layout rules
numeric precision
curve flattening tolerance
stroke join tolerance
optimizer operation/time budget
tool order
simulation speeds/timings
supported paper sizes
supported feature flags
```

Checksum/version compiler configuration входит в каждый результат. `.env` управляет deployment/limits, а versioned config — воспроизводимой геометрией.

Production startup не должен требовать plotter env на этом этапе, потому что реальный G-code выключен.

## 20. Зависимости

Перед добавлением библиотеки проверь:

- нет ли уже установленного XML/ZIP/SVG/geometry решения;
- можно ли использовать стандартную библиотеку;
- активность и безопасность пакета;
- ESM/CommonJS и Node.js 24 совместимость;
- determinism и отсутствие native dependency без необходимости;
- размер dependency tree.

Не добавляй headless browser для генерации простого SVG, OpenCV для векторизации текста, canvas native bindings без измеренной нужды, TSP solver или CAD framework.

Предпочитай небольшой собственный алгоритм над общей геометрической моделью, если задача ограничена polylines и nearest-neighbor/2-opt.

## 21. Тестовые fixtures

Создай обезличенные fixtures:

- одна строка кириллицы;
- латиница, цифры и пунктуация;
- несколько абзацев;
- heading + body;
- explicit line/page breaks;
- длинная строка и перенос слова;
- несколько страниц;
- bold/italic/underline/color с ожидаемыми warnings/слоями;
- несколько инструментов;
- отсутствующий glyph;
- неподдерживаемая таблица/изображение;
- A4 portrait и утверждённый тетрадный формат;
- A3 с consent;
- malformed handwriting asset;
- геометрия с несколькими очевидно переупорядочиваемыми strokes.

Golden outputs хранят normalized model, layout summary, SVG preview, statistics и checksums. Не хранить огромные binaries.

## 22. Unit tests

### Normalization/layout

- twips/EMU/points -> mm;
- Unicode normalization и code points;
- line/page breaks;
- wrapping на точной границе;
- overflow на новую страницу;
- margins/paper bounds;
- deterministic output;
- unsupported feature codes;
- A3 consent/version.

### Handwriting/vector

- glyph lookup;
- missing glyph;
- deterministic variants по seed;
- scale/baseline/advance;
- source/category/tool metadata сохраняются;
- invalid asset geometry отклоняется;
- bounding boxes корректны.

### Toolpath

- pen state machine;
- page/tool boundaries;
- отсутствие draw во время rapid;
- пустой layer не создаёт tool change;
- каждый input stroke присутствует ровно один раз.

### Optimizer

- idle distance уменьшается на подходящем примере;
- idle distance никогда не увеличивается;
- geometry fingerprint сохраняется;
- draw distance сохраняется в tolerance;
- irreversible stroke не разворачивается;
- reversible stroke может развернуться;
- dependency/page/tool order не нарушается;
- одинаковый seed/input даёт одинаковый route;
- operation budget завершает алгоритм предсказуемо;
- empty/single-stroke groups корректны.

### SVG

- escaping;
- запрет scripts/external URLs/foreignObject;
- deterministic serialization;
- limits;
- page size/viewBox;
- preview строится из готовой geometry, не меняет её.

## 23. Property и invariant tests

Используй property-based testing только там, где оно реально полезно:

- случайные finite polylines после optimizer содержат те же geometry fingerprints;
- сумма distances не становится `NaN/Infinity`;
- optimizer не увеличивает idle distance;
- serialization round-trip сохраняет coordinates в tolerance;
- permutation/reversal не теряет source IDs;
- layout никогда не помещает glyph за printable bounds либо возвращает явную ошибку;
- toolpath всегда завершает страницу с pen up.

Ограничь генераторы и seed, чтобы тесты были воспроизводимыми и быстрыми.

## 24. Integration tests

- migrations применяются на чистую PostgreSQL;
- compilation/job создаются атомарно;
- два worker-а не обрабатывают одну compilation;
- retry не дублирует artifacts/events;
- input checksum mismatch блокирует job;
- object storage contract сохраняет и читает artifacts/checksums;
- cancelled/replaced compilation не завершается поздним worker-ом;
- completed result можно полностью восстановить из БД + storage manifest;
- cleanup удаляет только временные/неопубликованные artifacts;
- один input/compiler/config создаёт тот же manifest checksum.

## 25. E2E tests

С fake Telegram и test storage:

- admin запускает compilation для оплаченного заказа;
- клиент и не-admin не могут запустить compilation;
- unpaid/payment-hold заказ блокируется;
- supported DOCX завершается preview/result;
- missing glyph/unsupported feature возвращает безопасную ошибку;
- повторный callback не создаёт второй active job;
- progress/status переживает restart worker-а;
- preview доступен только владельцу/admin по утверждённому правилу;
- новый handwriting/config version создаёт новую compilation;
- G-code/NC artifact не создаётся;
- ошибка notification не меняет completed result.

## 26. Производительность

Не оптимизируй преждевременно, но измерь:

- normalization time;
- layout time;
- vector generation time;
- optimization time;
- preview time;
- peak memory для representative fixtures;
- artifact sizes;
- strokes/points throughput.

Установи безопасные limits и timeout на основе измерений. `COMPILER_WORKER_CONCURRENCY` по умолчанию 1 до profiling Railway memory/CPU.

Если optimizer становится горячим участком, сначала профилируй. Не добавляй worker threads/native module без доказанной необходимости.

## 27. Безопасность

- Компиляция принимает только source, уже прошедший этап 3, но повторно проверяет checksum/status.
- Temp directory уникален и находится внутри разрешённого root.
- Любой cleanup проверяет resolved path и не удаляет workspace/root.
- Никакие пользовательские строки не вставляются в shell command.
- SVG безопасен для отображения.
- Artifact access проверяет owner/admin.
- Input limits защищают от CPU/memory/disk DoS.
- Логи не содержат текст документа, glyph data, storage signed URLs и personal data.
- Errors содержат code/source reference, но не raw XML/stack клиенту.
- Version/checksum проверяются на каждой границе.
- Admin manual start проходит server-side authorization.

## 28. Документация

После реализации обнови:

- `docs/architecture/compiler.md`;
- `docs/architecture/modules.md`;
- `docs/architecture/database.md`;
- `docs/architecture/events.md`;
- `docs/architecture/storage.md`;
- `docs/development/environment.md`;
- `docs/development/testing.md`;
- `docs/development/implementation-status.md`;
- отдельный `docs/architecture/compiler-supported-features.md` с точной таблицей supported/warning/error;
- ADR для handwriting asset format;
- ADR для compiler intermediate representation, если контракт утверждён.

Документируй реальные алгоритмы, tolerances, limits и версии. Не заявляй поддержку элемента, покрытого только placeholder-ом.

## 29. Проверка перед завершением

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

- golden compiler suite;
- optimizer property/invariant suite;
- PostgreSQL job concurrency suite;
- storage artifact contract tests;
- SVG security tests;
- deterministic checksum test минимум в двух чистых запусках;
- representative performance benchmark;
- migration from clean database;
- secret/artifact scan tracked files.

Не объявляй этап завершённым, если:

- preview строится из другой geometry, чем toolpath;
- optimizer не доказал сохранение геометрии;
- одинаковый input создаёт разные checksums без объяснимой versioned причины;
- unsupported features игнорируются;
- compilation зависит от текущих mutable catalog/config records;
- `.nc` выдаётся как production-ready без hardware profile.

## Критерии завершения

Этап завершён, только если:

1. Compiler запускается асинхронно и идемпотентно для допустимого оплаченного заказа.
2. `CompilationInput` является неизменяемым versioned snapshot с checksums.
3. Поддерживаемый DOCX subset преобразуется в детерминированный `NormalizedDocument` и PageLayout.
4. Preset handwriting asset создаёт strokes для утверждённого набора символов.
5. Geometry выражена в mm и не зависит от GRBL/пикселей.
6. Страницы, категории и инструменты разделены без потери source metadata.
7. Toolpath state machine корректна и не привязана к Z-командам.
8. Optimizer сохраняет geometry/draw distance и не увеличивает idle distance.
9. SVG preview безопасен, воспроизводим и строится из той же geometry.
10. `CompilationResult`, manifest, artifacts, statistics и warnings версионированы и проверены checksums.
11. Golden, property, PostgreSQL integration, storage и e2e тесты проходят.
12. Реальный G-code/NC и PlotterGateway не реализованы.
13. Supported/unsupported features и ограничения честно задокументированы.

## Формат итогового отчёта

После реализации сообщи только:

- какие модули, migrations, форматы и зависимости добавлены;
- какой DOCX subset поддержан;
- какой handwriting asset format выбран;
- статистику representative compilation до/после оптимизации;
- какие golden/invariant/security/performance тесты прошли;
- какие элементы остаются unsupported;
- какие решения нужны перед этапом 7 и production NC.

После этого остановись и не начинай ProductionModule или G-code без явного разрешения.

## Официальные источники

- [ECMA-376 Office Open XML](https://ecma-international.org/publications-and-standards/standards/ecma-376/)
- [SVG 2 specification](https://www.w3.org/TR/SVG2/)
- [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- [GRBL repository](https://github.com/gnea/grbl)
