# ADR-010: Минимальный GRBL/G-code subset

## Статус

Принято для software implementation; hardware support ещё не подтверждён.

## Контекст

Полный RS274/GRBL содержит команды, которые не нужны line-only plotter pipeline и усложняют безопасную проверку. Firmware, servo/spindle behavior и homing policy владельца пока не измерены.

## Решение

Generator выдаёт ASCII/LF только из:

- `G21` — millimeters;
- `G90` — absolute positioning;
- `G0 X… Y…` — pen-up relocation без `F`;
- `G1 Z… F…` — Z-axis pen control;
- `G1 X… Y… F…` — drawing lines.

Parser отклоняет `$`, `M`, arcs, relative mode, смену units, unknown words, comments и exponent notation. Перед публикацией выполняются allowlist/state/bounds/feed checks и round-trip comparison с typed toolpath. Каждый файл начинается после явных `G21/G90`, переводит перо в safe up и заканчивается pen-up.

## Последствия

- Servo/spindle pen control, arcs, canned cycles и hidden homing отсутствуют.
- Любое расширение subset требует новой generator version, profile schema/allowlist и golden/hardware tests.
- Поддержка синтаксиса не означает аппаратную безопасность до acceptance report.
