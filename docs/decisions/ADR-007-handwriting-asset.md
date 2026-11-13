# ADR 007 Формат handwriting asset

## Статус

Принято для прототипа этапа 6; production extension утверждено 2026-11-13.

## Решение

Asset v1 — versioned JSON со значениями `unitsPerEm`, ascent/descent, default advance и glyph map. Glyph определяется Unicode sequence, содержит advance/bounds и один или несколько variants из polyline strokes. Asset имеет SHA-256; конкретные ID, version и checksum входят в `CompilationInput`.

Runtime не использует установленные системные fonts и не читает TTF. Inter 4.1 и Montserrat 7.222 заранее конвертируются офлайн из официальных outline TTF в versioned SFF JSON с полилиниями контуров. Variant выбирается детерминированным SHA-256 seed-ом. Отсутствующий glyph блокирует compilation.

## Последствия

Формат прост для проверки и не зависит от установленных fonts. Prototype asset используется только тестами. Production assets имеют закреплённые upstream release/source checksum, полный поддерживаемый glyph set и разные canonical checksums. Контурный результат всё ещё требует визуальной и аппаратной owner acceptance.
