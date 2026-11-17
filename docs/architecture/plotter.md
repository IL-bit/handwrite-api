# PlotterGatewayModule

## Граница системы

Backend управляет заданиями и артефактами, но не открывает порт ESP32 из Railway. Локальный агент на компьютере владельца сам устанавливает исходящее соединение, получает назначенное задание, проверяет checksum, отправляет команды GRBL и подтверждает прогресс.

Транспорт agent-backend и agent-ESP32 не выбирается до лабораторной проверки. Возможные варианты оцениваются по существующей прошивке, надёжности, recovery и безопасности, а не по удобству разработки.

## Контракт будущего агента

- регистрация конкретного устройства с отзываемым credential;
- heartbeat с состоянием, firmware/profile version и активным job;
- lease одного production run;
- скачивание manifest/artifacts по короткоживущей авторизованной ссылке;
- команды `accept`, `started`, `progress`, `paused-for-tool-change`, `completed`, `failed` с idempotency key;
- возобновление после reconnect только после сверки GRBL state и позиции;
- локальная аварийная остановка имеет приоритет над backend.

## Профиль плоттера

Профиль фиксирует размеры workspace, units, допустимые X/Y/Z, travel/draw feed rates, acceleration, GRBL settings snapshot и способ управления ручкой. Compilation ссылается на конкретную версию профиля.

До первого реального NC нужно снять и проверить `$100..$102`, `$110..$112`, `$120..$122`, `$130..$132`, units, homing, soft limits и фактическую механику Z. Заявленные 2000/700 мм/с считаются неподтверждёнными и не используются.

### Система координат «лист → станок»

```text
p_rot  = rotate(point, rotationDegrees)   // в системе листа: X вправо, Y вниз
X_mach = originX + axisDirections.x * p_rot.x
Y_mach = originY + axisDirections.y * p_rot.y
```

`origin` в `MediaPlacement` — координата станка верхнего левого угла листа; `workspace`, `forbiddenZones` и зоны зажимов задаются в координатах станка. Для нашего станка (ход только X+ / Y−) `axisDirections = { x: 1, y: -1, z: 1 }`, `workspace = X[0..ход X], Y[−ход Y..0]`. Подробно — `docs/operations/plotter-profile.md`.

## Безопасность и recovery

- Agent credential привязан к устройству, хранится вне исходников и ротируется.
- Каждое задание проверяет checksum и plotter profile version.
- G-code проходит allowlist команд; workspace валидируется до и после генерации.
- Backend не считает job завершённым только по разрыву соединения.
- Автоматическое продолжение после потери питания запрещено до подтверждения позиции оператором.
- Смена инструмента — явная pause/ack операция.

## Условие реализации

Модуль остаётся документацией, пока не проведён аппаратный spike: инвентаризация прошивки, транспорт, homing, лимиты, единицы, управление Z, потоковая отправка, обработка `ok/error/alarm` и безопасная остановка.

## Реализация этапа 7

`PlotterProfile` хранится в PostgreSQL как versioned JSON schema v1 со snapshot workspace, осей, GRBL settings, Z pen control, feed limits, placements и измеренной calibration. Переход `DRAFT -> VERIFIED` требует admin role и полного hardware checklist; DB trigger делает verified/retired snapshot неизменяемым. Одновременно разрешён один `VERIFIED` профиль на `plotterCode`.

Env не создаёт `VERIFIED` профиль и не содержит выдуманных defaults оборудования. Пока реальный `$`-snapshot, placements, Z и безопасные feeds не измерены, job может находиться в очереди, но `ProductionCompilerService` fail-closed отклоняет NC generation.

Backend по-прежнему не открывает Serial/WebSocket и не отправляет команды ESP32/GRBL. На этапе 7 администратор получает checksum-проверенный NC через server-side authorized service и вручную подтверждает checklist, операции, abort/failure и completion.

## Реализация этапа 9A

`PlotterGatewayModule` реализует outbound HTTPS protocol v1, одноразовое enrollment, hash-only credentials, preassigned lease/fencing, permanent execution lock, typed events, reconciliation и scoped artifact proxy. Отдельный `apps/plotter-agent` хранит atomic checksummed journal и независимо валидирует manifest/NC.

GRBL send-response engine проверен только simulator fault suite. Реальные Serial/TCP adapter, firmware handshake и motion остаются заблокированы; agent отказывается запускаться как production hardware agent.
