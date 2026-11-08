# CompilerModule

## Назначение

Детерминированно преобразовать подтверждённый snapshot документа и оформления в проверенные артефакты производства. Telegram, цены, платежи и очередь не входят в модуль.

## Pipeline

```text
DOCX
  -> parse/normalize
  -> render + page model
  -> semantic categories
  -> layout with handwriting glyphs
  -> vector layers by page/tool
  -> geometric validation
  -> toolpaths
  -> path optimization
  -> G-code generation
  -> workspace/protocol validation
  -> preview + manifest + statistics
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
- `GCodeGenerator`: генерирует dialect конкретного проверенного plotter profile.
- `WorkspaceValidator`: проверяет bounding box, координаты, скорости, Z и запрещённые команды до публикации NC.
- `PreviewGenerator`: создаёт SVG/изображение и manifest для ручной проверки.

Названия интерфейсов уточняются при реализации. Не следует создавать по Nest service на каждый однострочный шаг: границы нужны там, где есть отдельный алгоритм или заменяемый внешний renderer.

## Оптимизация траекторий

Сначала формируется базовый корректный маршрут. Затем оптимизация выполняется отдельно внутри разрешённых групп `(page, tool, dependency layer)`:

1. Зафиксировать strokes с направлением, которое менять нельзя.
2. Для обратимых открытых strokes разрешить два конца.
3. Построить начальный маршрут детерминированной nearest-neighbor эвристикой.
4. Ограниченно улучшить 2-opt/локальным поиском, не пересекая dependency boundaries.
5. Сравнить drawing geometry до/после и принять результат только при сохранении инвариантов.

Точный TSP не нужен. Для воспроизводимости эвристика имеет стабильный tie-break. Сохраняются длина рисования, холостой путь до/после, pen lifts, tool changes и оценка времени.

## CompilationResult

Контракт содержит: compilation ID, source checksum, page count, artifacts с page/tool/kind/checksum, preview, tool sequence, статистику, оценку времени, workspace validation, warnings и структурированные errors. Ссылки на файлы — storage keys, не публичные URL.

## Fail-safe

До подтверждения параметров GRBL генератор может создавать только preview/intermediate SVG и помечать NC как недоступный. Любая неизвестная единица, отрицательная координата вне профиля, выход за workspace или неподдержанная команда блокирует `READY_TO_PRINT`.
