# ADR 007 Формат handwriting asset

## Статус

Принято для прототипа этапа 6.

## Решение

Asset v1 — versioned JSON со значениями `unitsPerEm`, ascent/descent, default advance и glyph map. Glyph определяется Unicode sequence, содержит advance/bounds и один или несколько variants из polyline strokes. Asset имеет SHA-256; конкретные ID, version и checksum входят в `CompilationInput`.

System font, TTF outline и raster tracing не используются. Variant выбирается детерминированным SHA-256 seed-ом. Отсутствующий glyph блокирует compilation.

## Последствия

Формат прост для проверки и не зависит от установленных fonts. Prototype asset доказывает pipeline, но не считается утверждённым production почерком; реальные strokes, метрики и symbol coverage должен утвердить владелец.
