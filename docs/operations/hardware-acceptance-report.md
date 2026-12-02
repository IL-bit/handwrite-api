# Hardware acceptance report — этап 7

Статус: **не выполнено; production NC заблокирован**.

Этот файл заполняется фактическими измерениями. Не копировать примерные или рекламные значения.

## Идентификация

- Plotter code/version: _не задано_
- ESP32 model: _не задано_
- Firmware/version: _не задано_
- Полный `$$` snapshot/checksum: _не задано_
- Reviewer и UTC timestamp: _не задано_

## Измеренные значения

- `$100/$101/$102` steps/mm: _не измерено_
- `$110/$111/$112` max feed, mm/min: _не измерено_
- `$120/$121/$122` acceleration: _не измерено_
- `$130/$131/$132` travel: _не измерено_
- Safe workspace/origin/axis directions: _не измерено_
- Homing, soft limits, limit switches: _не проверено_
- `Z_UP`, `Z_DOWN`, safe Z feed: _не измерено_
- Safe travel/draw feeds, mm/min: _не измерено_
- Verified media placements/clamps: _не измерено_
- Tool/page change timings: _не измерено_

При верификации профиля из бота («🖨 Профиль плоттера», см. `docs/operations/plotter-profile.md`) заполните таблицу фактическими значениями из загруженного JSON:

| Параметр                                           | Значение                            |
| -------------------------------------------------- | ----------------------------------- |
| `plotterCode` / версия профиля                     | _заполнить_                         |
| Прошивка (`firmwareName` `firmwareVersion`)        | _заполнить_                         |
| `axisDirections`                                   | _ожидается `{ x: 1, y: -1, z: 1 }`_ |
| `workspace` X / Y / Z, мм                          | _заполнить (Y ≤ 0)_                 |
| `originDescription`                                | _заполнить_                         |
| `penControl` up / down / feed                      | _заполнить_                         |
| `feeds` draw / rapid                               | _заполнить_                         |
| Placements (код, origin, поворот, поля)            | _заполнить_                         |
| `calibration.measuredAt`                           | _заполнить_                         |
| Checksum профиля                                   | _заполнить_                         |
| Тестовый лист: текст не зеркальный и не перевёрнут | _да / нет_                          |

## Acceptance runs

Для каждого пункта сохранить profile checksum, NC checksum, измерение/результат, reviewer и timestamp.

- [ ] Homing/origin без пера над бумагой
- [ ] Четыре безопасных угла workspace
- [ ] Pen up/down на малой скорости
- [ ] Квадрат известного размера и масштаб X/Y
- [ ] Линии на нескольких безопасных feeds
- [ ] Printable placement bounds
- [ ] Несколько strokes с pen lifts
- [ ] Две ручные смены инструмента
- [ ] Manual stop/abort/alarm procedure
- [ ] Final pen-up state

Профиль нельзя переводить в `VERIFIED`, пока все пункты не выполнены и отклонения не разобраны.

## Stage 9 status — 2026-11-11

Hardware acceptance не выполнялась. Transport, port/baud, firmware/settings, realtime commands, RX buffer, homing/origin persistence, reset, Z mechanics и actual feeds не подтверждены. Serial/TCP adapter не включён, motion/pen commands не отправлялись. Результат ограничен 9A simulator; 9B read-only probe, 9C dry-run, 9D consumable и 9E pilot обязательны.
