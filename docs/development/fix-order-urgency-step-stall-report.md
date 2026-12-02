# Отчёт — заказ не идёт дальше шага «срочность»

- ТЗ: `fix-order-urgency-step-stall.md`.
- Дата: 15.11.2026, `Asia/Bishkek`.
- Ветка: `fix/order-urgency-step-stall`.

## 1. Фактическая причина

### 1.1. Корневая причина (подтверждена на реальном PostgreSQL)

`CapacityService.reserve()` брал транзакционный advisory-lock так:

```ts
await transaction.$queryRaw`SELECT pg_advisory_xact_lock(${CAPACITY_RESERVATION_LOCK_ID})`;
```

`pg_advisory_xact_lock()` возвращает колонку типа `void` (OID 2278). `@prisma/adapter-pg`, через который работает `PrismaService`, не умеет десериализовать этот тип в `$queryRaw` и бросает `DriverAdapterError: UnsupportedNativeDataType`:

```
Invalid `prisma.$queryRaw()` invocation:
Raw query failed. Code: `N/A`. Message: `Failed to deserialize column of type 'void'. …`
```

Ошибка возникает **при каждом новом резерве** со статусом `FEASIBLE`, то есть ровно после нажатия `Продолжить с обычным сроком` для заказа с достижимым сроком. Во всех остальных местах проекта этот lock берётся через `$executeRaw` (`catalog-bootstrap`, `catalog-pricing-admin`, `compiler-resources`). Unit-тест `capacity.service.spec.ts` мокал `$queryRaw`, поэтому дефект не ловился.

Как это стало «тишиной»:

1. Это не HTTP-исключение, поэтому `knownErrorResponse()` возвращал `null` и `process()` пробрасывал ошибку (`BOT_PROCESSING_FAILED`).
2. `deliver()` уже ответил на callback пустым `answerCbQuery`, а `sendFailureResponse()` пытался ответить второй раз. Telegram отклонял повторный ответ, а `catch` его глотал (D1).
3. Резерв не создавался, quote тоже. Заказ оставался `CONFIGURING` со сроком и `urgency = STANDARD` и без суммы. `Продолжить оформление` снова приходил в `reserve()` и снова молча падал. Отсюда цикл из скриншотов.

Доказательство: `test/capacity-reservation.integration-spec.ts`. Первый тест воспроизводит ошибку адаптера на прямом `$queryRaw`, второй проходит через исправленный `reserve()` на реальной БД (`handwrite_test`, PostgreSQL 16).

### 1.2. Что не удалось проверить (раздел 3 ТЗ)

- **Логи Railway и read-only запросы к prod-БД по заказу `e77ef697-70d2-4a28-b22a-138faec5110d` не выполнялись**: в этом окружении нет доступа к Railway (нет CLI и учётных данных) и к production-БД.
- Поэтому причина для конкретного заказа установлена по коду и воспроизведена на тестовой БД, но **не сверена с логами**. Ожидаемая картина в логах около 19:55–19:57: `Telegram update processing failed` с `errorCode: BOT_PROCESSING_FAILED` для callback `order:urgency:standard` и для последующих `order:continue:*`; `ProcessedTelegramUpdate.status = FAILED` с `lastErrorCode = BOT_PROCESSING_FAILED`; ни одной `CapacityReservation` и `PriceQuote` по заказу.
- После деплоя в логах сбоев появятся поля `errorClass`, `errorMessage`, `prismaCode` и `requestId` (п. 4.4). Сверить их можно по коду обращения `HW-XXXXXX` с экрана клиента.

## 2. Исправленные дефекты

| Дефект                                | Исправление                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Файлы                                                                                                        |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Корневая причина                      | Lock через `$executeRaw`. Ошибки сериализации `P2034` в транзакции `createQuote` повторяются до 3 раз (запись quote идемпотентна)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `src/modules/pricing/capacity.service.ts`, `src/modules/pricing/pricing-application.service.ts`              |
| **D1** тихий сбой                     | `deliver()` отвечает на callback **ровно один раз** и уже после `process()`, с `callbackAnswer` ответа. Поэтому toast'ы `acknowledge()` (например `Этот носитель сейчас недоступен`) теперь доходят до клиента. Неизвестная ошибка в `process()` возвращает экран `⚠️ Не удалось выполнить действие` с `Код обращения: HW-XXXXXX` и кнопками `🔄 Повторить` (только для идемпотентных callback), `📦 Открыть заказ`, `📞 Поддержка`. Если `process()` всё-таки бросил исключение, транспорт отправляет сообщение, а не второй toast. В логах есть безопасные `errorClass`/`errorMessage`/`prismaCode` (email и длинные числа маскируются) | `src/modules/bot/telegram.transport.ts`, `src/modules/bot/bot.service.ts`                                    |
| **D2** `chooseUrgency` → `UNKNOWN`    | Заказ берётся из `session.orderId` или `findActiveDraft`. Если срок задан и статус `CREATED/CONFIGURING`, urgency записывается и расчёт продолжается: напрямую при `AWAITING_URGENCY`, иначе через resolver. В остальных случаях показывается актуальный шаг (`new-screen`). Повторное нажатие той же срочности не вызывает `configure()`, поэтому резерв и quote не пересоздаются                                                                                                                                                                                                                                                        | `bot.service.ts`                                                                                             |
| **D3** stale-guard сбрасывал прогресс | Stale `order:*` идёт в resolver, а не в `startOrder()`. Кнопка срочности со «старого» экрана выполняется, если БД всё ещё ждёт этот выбор: `AWAITING_URGENCY` для активного черновика либо срок задан, а urgency пуст или совпадает. Гонку экрана устраняет отдельная колонка `BotSession.screenRevision` (миграция `20261115200000_bot_session_screen_revision`): `reserveScreen`/`rememberReservedScreen` больше не используют общий `version`, который меняет `setSession()`                                                                                                                                                           | `bot.service.ts`, `prisma/schema.prisma`, миграция, `src/health/health.controller.ts` (`REQUIRED_MIGRATION`) |
| **D4** нет единого resolver           | `resolveOrderStep(user, orderId)`: тариф → носитель → DOCX → гейты анализа (анализ/ошибка/warnings/A3/рисунки) → шрифт → инструменты → срок → срочность → действующий `OFFERED` quote (показывается без пересчёта) → `reserveCapacityAndContinue`. Сессия и `flowData` пересобираются из БД. Его используют `startOrder`, `continueOrder`, `showOrderStatus`/`ORDER_STATUS`, stale-recovery и `chooseUrgency`                                                                                                                                                                                                                             | `bot.service.ts`                                                                                             |
| **4.5** причины отказа                | `ConflictException` из `createQuote`/`reserve` бросаются с машинными кодами: `ORDER_DEADLINE_REQUIRED`, `CAPACITY_RESERVATION_EXPIRED`, `CAPACITY_ESTIMATE_INCOMPLETE`, `PRICING_UNAVAILABLE` (плюс `catalogReadiness.reconcile()` для уведомления владельца), `EXPRESS_PRICING_UNAVAILABLE`, `DRAWING_ASSESSMENT_INCOMPLETE`, `ORDER_TARIFF_UNAVAILABLE`, `ORDER_MEDIA_UNAVAILABLE`, `ORDER_HANDWRITING_UNAVAILABLE`, `ORDER_TOOLS_UNAVAILABLE`, `ORDER_CHANGED`. Для каждого есть свой текст и кнопка. Новые callback: `order:calculate`, `order:change:tariff`, `order:change:handwriting`, `order:change:tools`                       | `pricing-application.service.ts`, `capacity.service.ts`, `bot.service.ts`, `bot.constants.ts`                |
| **D5** карточка заказа                | Если все параметры заданы, а quote нет: «Следующий шаг: рассчитать стоимость» и кнопка `🧾 Рассчитать стоимость`. При действующем quote: «подтвердить расчёт», сумма, срок действия и кнопка `🧾 Открыть расчёт`. При `AWAITING_CAPACITY_REVIEW`: «срок на ручной проверке администратором». Кнопки возобновления всегда ведут в resolver                                                                                                                                                                                                                                                                                                 | `bot.service.ts`                                                                                             |

Ограничения раздела 7 соблюдены: финансовая модель, коэффициенты и цены не менялись, `EXPRESS` не публикуется, catalog release не затронут.

## 3. Тесты

Новые и обновлённые:

- `src/modules/bot/bot.service.urgency-step.spec.ts` (23 теста, in-memory фейки сессии и заказа) покрывает пункты 1, 3–9 раздела 5:
  - сквозной путь «шрифт → инструменты → текст срока → `Продолжить с обычным сроком`» заканчивается экраном `🧾 Твой заказ` с `✅ Подтвердить заказ` и `AWAITING_QUOTE_CONFIRMATION`;
  - незаписанный `screenMessageId` и устаревший выбор срочности не возвращают клиента к инструментам;
  - `chooseUrgency` при другом `state` и при истёкшей сессии;
  - повторное нажатие не создаёт второй резерв или quote;
  - произвольная ошибка `createQuote` даёт экран с кодом обращения;
  - все коды из таблицы 4.5;
  - `continueOrder` с quote и без него;
  - `rememberReservedScreen` после `setSession`;
  - три состояния карточки.
- `src/modules/pricing/pricing-application.service.spec.ts`, пункт 2: правила собраны из `catalog-bootstrap.manifest.ts` (бесплатный A4, только `STANDARD`). С реальным `PricingService` quote создаётся, итог > 0, строка `MEDIA` = `0.00`. Также проверены повтор при `P2034` и код `EXPRESS_PRICING_UNAVAILABLE`.
- `src/modules/bot/telegram.transport.spec.ts`, пункт 5: `answerCbQuery` вызывается ровно один раз при экране ошибки, при исключении в `process()` и для toast-only ответа.
- `src/modules/pricing/capacity.service.spec.ts`: мок lock переведён на `$executeRaw`, а `$queryRaw` в моке теперь падает, как реальный адаптер.
- `test/capacity-reservation.integration-spec.ts`: реальная БД, воспроизведение ошибки адаптера и успешный идемпотентный резерв.

Результаты (локально, Node 24, PostgreSQL 16 в docker, `TEST_DATABASE_URL` → `handwrite_test`):

| Команда                         | Результат                                                          |
| ------------------------------- | ------------------------------------------------------------------ |
| `npm test`                      | 54 suites, 243 tests — passed                                      |
| `npm run test:integration`      | 9 suites, 17 tests — passed (миграция `screen_revision` применена) |
| `npm run test:e2e`              | 3 suites, 14 tests — passed                                        |
| `npm run lint`                  | 0 problems                                                         |
| `npx prettier --check src test` | clean                                                              |
| `npm run build`                 | passed                                                             |

## 4. Ручная приёмка (раздел 6)

**Не выполнялась**: нет доступа к staging/prod и Telegram-боту из этого окружения. После деплоя проверить:

1. Сценарий из раздела 1 ТЗ новым пользователем: после `Продолжить с обычным сроком` появляется `🧾 Твой заказ`, затем `✅ Подтвердить заказ` → экран оплаты.
2. Отправить срок, дождаться уведомления воркера, нажать кнопку срочности: появляется расчёт.
3. Заказ `e77ef697-…`: `Продолжить оформление` в карточке ведёт к расчёту. Если 16.11.2026 10:00 к этому моменту уже недостижим, бот покажет «Выбранный срок недостижим» с ближайшим доступным временем.
4. В логах нет `BOT_PROCESSING_FAILED` для этих шагов.

## 5. Деплой

- Новая миграция `20261115200000_bot_session_screen_revision` (`ALTER TABLE "bot_sessions" ADD COLUMN "screen_revision" INTEGER NOT NULL DEFAULT 0`) аддитивна и безопасна для работающих сессий. Применяется стандартным `npm run db:deploy`.
- `/health/ready` теперь требует эту миграцию (`REQUIRED_MIGRATION`).
