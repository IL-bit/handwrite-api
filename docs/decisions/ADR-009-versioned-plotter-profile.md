# ADR-009: Versioned plotter profile

## Статус

Принято для этапа 7. Production readiness заблокирована до первой аппаратной приёмки.

## Контекст

Workspace, GRBL settings, Z positions, feeds и placement влияют на безопасность и байты NC. Mutable env/global constants не позволяют воспроизвести старый artifact и могут незаметно изменить повторную печать.

## Решение

Хранить каждый hardware snapshot отдельным `PlotterProfile(plotterCode, version, configurationChecksum)`. Новая конфигурация создаёт новую `DRAFT` запись. Только администратор после полного hardware checklist переводит её в `VERIFIED`; DB trigger запрещает изменение verified/retired snapshot, а partial unique index оставляет один verified profile на plotter.

`ProductionJob`, manifest и artifact metadata сохраняют точные profile ID/version/checksum. Retired profile остаётся в истории, но не принимается для новой генерации. Env управляет только worker/limits и никогда автоматически не верифицирует оборудование.

## Последствия

- Повторяемость и аудит важнее удобства редактирования на месте.
- Ошибка или новое измерение требуют новой версии.
- Без реального verified profile очередь работает, но NC generation fail-closed.
