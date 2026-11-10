# CompilerModule

## Назначение

Детерминированно преобразовать подтверждённый snapshot документа и оформления в проверенные артефакты производства. Telegram, цены, платежи и очередь не входят в модуль.

## Pipeline

```text
DOCX
  -> validated OOXML parts from DocumentProcessingModule
  -> NormalizedDocument v1
  -> PageLayout v1 in millimeters
  -> handwriting polylines grouped by page/dependency/tool
  -> bounded deterministic path optimization
  -> platform-neutral toolpath
  -> safe SVG preview + manifest + statistics
```

Каждый шаг получает типизированный input и возвращает result с warnings/errors. Промежуточная модель версионируется и может сохраняться для диагностики. Один `Compilation` фиксирует checksum source, snapshot оформления, версии compiler, renderer, handwriting assets и plotter profile.

## Компоненты

- `DocxParser`: извлекает структуру, стили, изображения и явные page breaks, но не объявляет реальный page count.
- `DocumentRenderer`: через заменяемый адаптер рендерит DOCX и определяет фактические страницы. Первый кандидат — LibreOffice headless после spike.
- `SemanticClassifier`: определяет категории текста по утверждённым правилам форматирования.
- `PageLayout`: применяет бумагу, поля, интервалы, масштаб и glyph metrics.
- `HandwritingEngine`: выбирает варианты glyph, kerning/spacing и strokes без превращения почерка в обычный системный font.
- `LayerResolver`: группирует геометрию по странице, инструменту и обязательному порядку наложения.
- `ToolpathGenerator`: превращает геометрию в strokes с pen-up/pen-down semantics.
- `PathOptimizer`: меняет только допустимый порядок и направление независимых strokes.
- `PreviewGenerator`: создаёт SVG/изображение и manifest для ручной проверки.

`GCodeGenerator` и `WorkspaceValidator` не реализованы на этапе 6. Ни один enum artifact не допускает NC/G-code.

Названия интерфейсов уточняются при реализации. Не следует создавать по Nest service на каждый однострочный шаг: границы нужны там, где есть отдельный алгоритм или заменяемый внешний renderer.

## Оптимизация траекторий

Сначала формируется базовый корректный маршрут. Затем оптимизация выполняется отдельно внутри разрешённых групп `(page, tool, dependency layer)`:

1. Зафиксировать strokes с направлением, которое менять нельзя.
2. Для обратимых открытых strokes разрешить два конца.
3. Построить начальный маршрут детерминированной nearest-neighbor эвристикой.
4. Остановиться по детерминированному operation budget.
5. Сравнить drawing geometry и draw distance до/после; принять маршрут только если idle distance не увеличился.

Точный TSP не нужен. Для воспроизводимости эвристика имеет стабильный tie-break. Сохраняются длина рисования, холостой путь до/после, pen lifts, tool changes и оценка времени.

## CompilationResult

Контракт содержит: compilation ID, source checksum, page count, artifacts с page/tool/kind/checksum, preview, tool sequence, статистику, оценку времени, workspace validation, warnings и структурированные errors. Ссылки на файлы — storage keys, не публичные URL.

## Fail-safe

До подтверждения параметров GRBL генератор может создавать только preview/intermediate SVG и помечать NC как недоступный. Любая неизвестная единица, отрицательная координата вне профиля, выход за workspace или неподдержанная команда блокирует `READY_TO_PRINT`.

## Реализация этапа 6

- `CompilationInput` является immutable JSON snapshot. Его semantic checksum исключает только собственный ID и timestamp создания.
- Worker получает durable lease из PostgreSQL, повторно проверяет source/asset/config checksums и публикует metadata только после записи всех private artifacts.
- Поддержаны A4/A3, левые поля, абзацы, headings, line/page breaks, word wrapping и page overflow. A3 требует consent текущего analysis.
- Formatting не меняет физическую геометрию: heading/emphasis используются для tool mapping, а bold/italic/underline/color дают стабильный warning.
- Handwriting asset v1 хранит Unicode sequence, advance, bounds, variants и polyline strokes. Variant выбирается SHA-256 seed-ом.
- SVG не содержит script, external URL, CSS, HTML или `foreignObject`; labels XML-escaped, размеры и лимиты проверяются.
- Manifest не содержит public URL и строится без изменчивых storage keys, поэтому checksum воспроизводим для одинаковой геометрии и версий.

Точный supported subset зафиксирован в [compiler-supported-features.md](compiler-supported-features.md).

## Production extension этапа 7

Production не изменяет `CompilationResult` этапа 6. `ProductionCompilerService` читает checksum-проверенный `TOOLPATH`, применяет одну rotation/translation матрицу подтверждённого `MediaPlacement` и публикует отдельные immutable `ProductionArtifact`.

Перед публикацией NC выполняются две независимые проверки:

1. typed geometry проверяется на finite coordinates, printable/workspace bounds и пересечение profile/clamp forbidden zones;
2. готовый ASCII NC заново разбирается минимальным parser-ом, после чего проверяются allowlist, units, absolute mode, X/Y/Z/feed, final pen-up и совпадение draw geometry в tolerance `0.001 mm`.

Поддерживается только line subset `G21`, `G90`, `G0 X Y`, `G1 Z F`, `G1 X Y F`. `$`-команды, arcs, relative positioning, смена units, `M` commands, comments и exponent notation отклоняются. Один `(page, tool)` создаёт один `.nc`; production manifest связывает NC с compilation/profile/generator checksums и ручной последовательностью оператора.
