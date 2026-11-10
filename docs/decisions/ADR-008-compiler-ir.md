# ADR 008 Промежуточное представление Compiler

## Статус

Принято для прототипа этапа 6.

## Решение

Pipeline использует versioned JSON-модели `CompilationInput`, `NormalizedDocument`, `PageLayout`, grouped polylines, platform-neutral toolpath и manifest. Все координаты — миллиметры. Чистые этапы не зависят от NestJS, Prisma, filesystem и сети.

Optimizer может менять только порядок независимых strokes и полное направление reversible open stroke. Fingerprints, draw distance и idle distance проверяются до публикации. SVG строится из той же optimized geometry, что toolpath.

## Последствия

Артефакты можно проверять и воспроизводить без плоттера. GRBL origin, Z semantics, feed rates и G-code dialect остаются будущими adapters и не входят в IR v1.
