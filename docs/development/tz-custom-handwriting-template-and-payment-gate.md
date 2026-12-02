# ТЗ: собственный почерк — сначала PDF-шаблон, потом оплата, и только потом генерация JSON

Дата: 17.11.2026 · Ветка-основа: `main`

## 0. Что нужно бизнесу

Клиент создаёт собственный почерк в боте. Порядок должен быть строго такой:

1. Клиент называет шрифт → бот **сам отправляет ему персональный PDF-шаблон**
   (`HW-SFF-3.1`) с инструкцией.
2. Клиент распечатывает, заполняет и присылает заполненный PDF. Без заполненного шаблона
   дальше пройти нельзя.
3. Бот быстро проверяет, что это именно его шаблон и он читается (без построения шрифта).
4. Клиент **оплачивает подготовку почерка**.
5. Только после того, как администратор подтвердил оплату, бот запускает обработку и
   создаёт почерк в нашем формате — **SFF v1 JSON** (`HandwritingAsset`,
   `docs/handwriting/STROKE_FONT_FORMAT.md`).
6. Клиент смотрит превью и подтверждает → шрифт `ACTIVE`, заказы, которые его ждали,
   разблокируются.

## 1. Как сейчас (по коду)

```text
/start → «Создать свой шрифт»  → шаг name → CustomHandwritingService.create  (profile DRAFT, preparation AWAITING_UPLOAD)
шаг upload (экран «3 из 5»)   → шаблон только по кнопке «📄 Скачать PDF-шаблон»                                   ⚠️
клиент шлёт PDF               → AutomatedHandwritingService.acceptSamples → preparation PENDING                  ❌ сразу в очередь
worker processNext (5 c)      → Python process → SFF JSON + preview → AWAITING_CONFIRMATION                      ❌ без оплаты
клиент «Подтвердить»          → activateCandidate → HandwritingAsset ACTIVE, profile ACTIVE
заказ с этим шрифтом          → в счёте строка HANDWRITING_SETUP «подготовка один раз» (если ещё не оплачена)
```

| #   | Где                                                                        | Проблема                                                                                                                                                                                                                                                           |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A   | `automated-handwriting.service.ts` `acceptSamples` (стр. ~247–260)         | После загрузки PDF статус сразу `PENDING` → `processNext` берёт задачу и строит JSON. **Оплата никак не проверяется.** Клиент получает готовый шрифт бесплатно, платит только если потом закажет.                                                                  |
| B   | `bot.service.ts` `handwritingUploadScreen` / `downloadHandwritingTemplate` | Шаблон не отправляется автоматически, он спрятан за кнопкой. Мастер «1 из 5 → 3 из 5» — шаг 2 фактически отсутствует.                                                                                                                                              |
| C   | `pricing-application.service.ts:168–179` (`customPriceEligible`)           | Заказ с неготовым custom-шрифтом можно оценить только в операторских статусах `AWAITING_OPERATOR_TTF / _REVIEW`. Для автоматического сценария (`PENDING` и т.п.) — `ORDER_HANDWRITING_UNAVAILABLE`. То есть оплатить «до генерации» через заказ сейчас невозможно. |
| D   | `pricing.service.ts:260–285`, `hasPaidCustomHandwritingSetup`              | Цена подготовки (`customHandwritingSetupPrices`) есть, факт оплаты определяется по `PAID`-счёту со строкой `HANDWRITING_SETUP` / `ruleCode = handwriting-setup:<profileId>`. Это и будет «ключом» к запуску генерации.                                             |
| E   | `payment-review.service.ts:212`, `orders.service.ts:423/540`               | Удержание производства уже есть: оплаченный заказ с неготовым шрифтом → `WAITING_FOR_HANDWRITING` + `HANDWRITING_NOT_READY`; `activateCandidate` снимает удержание. Переиспользуем, менять не нужно.                                                               |
| F   | `handwriting-engine/worker.py`                                             | Есть только `generate-template` и полный `process`. Нет быстрой предпроверки (QR/маркеры/число страниц) — без неё клиент заплатит за нечитаемый скан.                                                                                                              |

## 2. Решение: способ оплаты

**Решение владельца (17.11.2026): оплата подготовки в составе первого заказа.**
Строка `HANDWRITING_SETUP` в счёте уже существует, удержание производства и разблокировка
заказа уже реализованы (п. E). Клиент: создаёт шрифт → заполняет шаблон → оформляет заказ
с этим шрифтом → платит один счёт (заказ + подготовка) → после подтверждения оплаты бот
генерирует JSON.

**Отклонённая альтернатива (отдельная оплата шрифта без заказа)** — отдельный счёт только за
подготовку. Требует, чтобы `Invoice.orderId` стал необязательным и появился
`Invoice.handwritingProfileId`, а `PaymentAttempt.receiptFile` перестал зависеть от
`OrderFile`; затрагивает `invoices.service`, `payments.service`, `payment-review.service`
и экраны оплаты в боте. Объём в 2–3 раза больше; в эту задачу не входит. П. 3.4 написан
так, чтобы «ключ оплаты» (`paidAt` / `paidInvoiceId`) при необходимости можно было
расширить вторым источником без переделки.

## 3. Что сделать

### 3.1 Новый статус подготовки

`HandwritingPreparationStatus` (Prisma enum, миграция):

```text
AWAITING_UPLOAD      — шаблон отправлен, ждём заполненный PDF
PRECHECKING          — новый: быстрая предпроверка загруженного PDF
AWAITING_PAYMENT     — новый: PDF принят, ждём оплату подготовки
PENDING → PROCESSING — генерация JSON (только после оплаты)
NEEDS_SAMPLES        — нужен повторный PDF (до или после оплаты)
AWAITING_CONFIRMATION → COMPLETED
FAILED, CANCELLED, AWAITING_OPERATOR_TTF, AWAITING_OPERATOR_REVIEW — как сейчас
```

Добавить в `HandwritingPreparation`:

| Поле             | Тип         | Смысл                                                                  |
| ---------------- | ----------- | ---------------------------------------------------------------------- |
| `templateSentAt` | `DateTime?` | когда бот отправил шаблон клиенту (п. 3.2)                             |
| `paidAt`         | `DateTime?` | когда подтверждена оплата подготовки                                   |
| `paidInvoiceId`  | `String?`   | счёт, которым оплачена подготовка (FK `Invoice`, `onDelete: Restrict`) |

Переходы описать в одном месте (`handwriting-preparation-state.ts`, по аналогии с
`invoice-state.ts` / `payment-state.ts`) и покрыть тестом таблицы переходов.

### 3.2 Мастер в боте: шаблон отправляется сам

`bot.service.ts`, `CUSTOM_HANDWRITING_WIZARD`:

| Шаг    | Экран                                                                                                                                                                                                                                                                                                                                                         |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 из 5 | «Как назвать шрифт?» (как сейчас)                                                                                                                                                                                                                                                                                                                             |
| 2 из 5 | После ввода имени бот **сразу отправляет документ** `handwriting-template-<имя>.pdf` (`templateArtifact`) + инструкцию: печать 100%, тёмная ручка, один символ в клетке, не касаться рамки, не обрезать маркеры, все 13 страниц по порядку в один PDF. Пишется `templateSentAt`. Кнопки: «📎 Я заполнил — загрузить», «📄 Прислать шаблон ещё раз», «Отмена». |
| 3 из 5 | Ждём PDF документом (как сейчас `handwritingUploadScreen`, текст без изменений по лимитам).                                                                                                                                                                                                                                                                   |
| 4 из 5 | Результат предпроверки (п. 3.3). Если ок — «✅ Шаблон принят. Чтобы мы создали шрифт, оплатите подготовку: <цена> сом. Оплата — при оформлении заказа с этим шрифтом.» Кнопки: «🛒 Оформить заказ с этим шрифтом», «Мои шрифты».                                                                                                                              |
| 5 из 5 | После оплаты: «⏳ Оплата подтверждена, создаём шрифт» → затем превью и «✅ Подтвердить шрифт» (как сейчас `showCustomHandwritingCard`).                                                                                                                                                                                                                       |

- Цена — из опубликованных `customHandwritingSetupPrices` (персональная или
  `CUSTOM_HANDWRITING_PRICING_KEY`). Если цена не опубликована — «Подготовка своего
  шрифта временно недоступна» и не принимать PDF (не брать у клиента работу, которую не
  можем продать).
- Загрузка PDF без `templateSentAt` невозможна (на случай старых сессий — отправить
  шаблон и вернуть на шаг 2).
- Карточка шрифта (`showCustomHandwritingCard`) и `customHandwritingStatus`: тексты для
  `PRECHECKING` («проверяем шаблон») и `AWAITING_PAYMENT` («ожидает оплаты подготовки»,
  кнопка «🛒 Оформить заказ»).
- Старый текст «Заказ можно оформить после отправки PDF, но производство начнётся только
  после подтверждения шрифта» оставить для `AWAITING_PAYMENT`.

### 3.3 Предпроверка PDF до оплаты

Цель — не взять деньги за скан, который заведомо не обработается.

1. `worker.py precheck --input submission.pdf --reference ID --output-report report.json`:
   рендер каждой страницы, QR (`HWSFF|version|reference|page|total`), 4 маркера,
   число и порядок страниц. **Не** извлекает glyph и не строит SFF. Ответ:
   `{"status":"OK"}` или `{"status":"NEEDS_CORRECTION","problems":[...]}` с кодами
   `TEMPLATE_REFERENCE_MISMATCH`, `MARKERS_NOT_FOUND`, `PAGE_COUNT_MISMATCH`,
   `CELL_OUTSIDE_PAGE`. Опционально — грубая проверка «клетки не пустые» (доля пустых
   клеток > 10 % → `TOO_MANY_EMPTY_CELLS`), без векторизации.
2. `HandwritingProcessingEngine.precheck(storageKey, profileId)` — тот же безопасный запуск
   CLI, таймаут меньше (`HANDWRITING_PRECHECK_TIMEOUT_MS`, по умолчанию 120 000).
3. `acceptSamples`: сохраняет файл как сейчас, но ставит `PRECHECKING`, а не `PENDING`.
   Тот же фоновый цикл забирает `PRECHECKING`:
   - OK → `AWAITING_PAYMENT`, либо сразу `PENDING`, если подготовка этого профиля уже
     оплачена (`paidAt != null` — повторная загрузка после оплаты бесплатна);
   - NEEDS_CORRECTION → `NEEDS_SAMPLES` + уведомление клиенту со списком проблем.
4. Если `HANDWRITING_ENGINE_ENABLED=false` — предпроверка пропускается, статус
   `AWAITING_PAYMENT` (fail-open только для предпроверки; генерация по-прежнему
   fail-closed).

### 3.4 Оплата — ключ к генерации

1. `pricing-application.service.ts` `customPriceEligible`: добавить
   `AWAITING_PAYMENT` (и `PENDING / PROCESSING / NEEDS_SAMPLES / AWAITING_CONFIRMATION`,
   если подготовка уже оплачена другим счётом и строка не нужна). Условие:
   `sourceFiles` содержит `CLIENT_PDF`. `EXPRESS` для неготового шрифта — запрет
   остаётся.
2. Строка счёта `HANDWRITING_SETUP` начисляется, пока `paidAt == null`
   (вместо/в дополнение к `hasPaidCustomHandwritingSetup` — оставить его как резервную
   проверку для старых данных).
3. Новый обработчик outbox `payment.confirmed.v1` → `HandwritingSetupPaymentHandler`:
   - читает `priceSnapshot` подтверждённого счёта; если там строка
     `kind = HANDWRITING_SETUP`, `ruleCode = handwriting-setup:<profileId>` —
   - в транзакции: `preparation.paidAt = now`, `paidInvoiceId`, и если статус
     `AWAITING_PAYMENT` → `PENDING`, `availableAt = now`, `attempts = 0`;
   - `botNotification` `HANDWRITING_PAYMENT_CONFIRMED` клиенту: «Оплата подготовки
     получена, создаём шрифт (обычно до N минут)»;
   - идемпотентность: ключ `handwriting-setup-paid:<profileId>:<invoiceId>`; повторное
     событие ничего не меняет.
4. **Жёсткая защита в воркере**: `processNext` берёт задачи только с `paidAt IS NOT NULL`
   (условие и в `findFirst`, и в `updateMany`-захвате). Даже если кто-то вручную выставит
   `PENDING`, без оплаты JSON не построится.
5. Отмена/возврат оплаты (если счёт переходит из `PAID` в `REFUNDED`/аналог):
   `paidAt = null`; если шрифт ещё не `ACTIVE` — статус обратно `AWAITING_PAYMENT`.
   Уже активированный шрифт не отзывается автоматически — только администратором.

### 3.5 Генерация JSON (после оплаты)

Существующий `process` → SFF v1 без изменений формата:

- `schemaVersion: 1`, `unitsPerEm: 1000`, все 169 glyph шаблона, полилинии в
  координатах em (Y вниз), `advanceWidth`, `boundingBox`, `variants[0].strokes`.
- Проходит `parseHandwritingAsset` и проверку полноты
  `SUPPORTED_HANDWRITING_CHARACTERS` (как в `confirm`).
- Результат: кандидат `.sff.json` + preview PNG → `AWAITING_CONFIRMATION` →
  клиент подтверждает → `HandwritingAsset` v N `ACTIVE` (checksum в snapshot компиляции).
- Ошибки по glyph после оплаты → `NEEDS_SAMPLES`; повторная загрузка **не требует новой
  оплаты** (`paidAt` сохраняется, после предпроверки сразу `PENDING`).
- Лимит бесплатных повторов после оплаты — `HANDWRITING_MAX_PAID_RETRIES` (по умолчанию 3);
  дальше — «Свяжитесь с поддержкой», статус `FAILED`, уведомление администратору.

### 3.6 Администратор

- Уведомление при `AWAITING_PAYMENT` не нужно; при `FAILED` после оплаты — нужно
  («Шрифт `<имя>` клиента `<id>` оплачен, но не обработан: `<errorCode>`»).
- В админ-карточке почерка (`getForAdmin`): `templateSentAt`, статус, `paidAt`, ссылка
  на счёт, версии `CLIENT_PDF`, кнопки «⬇️ PDF клиента», «⬇️ JSON (SFF)» для активного
  asset.
- Операторский fallback (`acceptTtf`, `acceptEngineeringAsset`) — тоже только при
  `paidAt != null`, иначе `ConflictException('Handwriting setup is not paid')`.
- Аудит: `HANDWRITING_TEMPLATE_SENT`, `HANDWRITING_PRECHECK_PASSED`,
  `HANDWRITING_SETUP_PAID`, `HANDWRITING_ASSET_ACTIVATED`.

## 4. Тесты

- `handwriting-preparation-state.spec`: разрешённые/запрещённые переходы, в т.ч.
  `AWAITING_PAYMENT → PROCESSING` запрещён, `AWAITING_UPLOAD → PENDING` запрещён.
- `automated-handwriting.service.spec`:
  - `acceptSamples` → `PRECHECKING`, не `PENDING`;
  - precheck OK без оплаты → `AWAITING_PAYMENT`; `processNext` такую задачу **не берёт**;
  - precheck OK при `paidAt != null` → `PENDING`;
  - `processNext` не захватывает `PENDING` с `paidAt = null`;
  - повторная загрузка после оплаты не сбрасывает `paidAt`.
- `HandwritingSetupPaymentHandler.spec`: счёт со строкой `HANDWRITING_SETUP` → `PENDING`;
  без строки — ничего; повторное событие идемпотентно; чужой профиль не трогается.
- `pricing-application.service.spec`: заказ с шрифтом в `AWAITING_PAYMENT` оценивается и
  содержит строку подготовки; при `paidAt != null` — строки нет; `EXPRESS` — отказ.
- `worker` (`handwriting-engine/tests`): `precheck` на пустом шаблоне → OK по маркерам/QR;
  чужой reference → `TEMPLATE_REFERENCE_MISMATCH`; обрезанная страница →
  `MARKERS_NOT_FOUND`; precheck не создаёт SFF.
- Бот: после имени приходит документ-шаблон; загрузка без шаблона невозможна; экран
  «ожидает оплаты» с ценой; без опубликованной цены PDF не принимается.
- E2E (in-memory): создать шрифт → шаблон → загрузить заполненный синтетический PDF →
  `AWAITING_PAYMENT` → заказ → счёт с подготовкой → подтверждение оплаты →
  `PENDING → AWAITING_CONFIRMATION` → подтверждение → asset `ACTIVE`, заказ
  `WAITING_FOR_HANDWRITING → PAID`, hold снят.

## 5. Документация

- `docs/handwriting/API_CONTRACTS.md`: команда `precheck`, новая цепочка статусов
  `AWAITING_UPLOAD → PRECHECKING → AWAITING_PAYMENT → PENDING → PROCESSING → …`.
- `docs/handwriting/ARCHITECTURE.md`: схема с шагом оплаты, правило «нет `paidAt` — нет
  генерации».
- `docs/business/pricing.md` / `payments.md`: подготовка шрифта оплачивается до генерации,
  повторные загрузки после оплаты бесплатны (до лимита).
- `docs/development/environment.md`: `HANDWRITING_PRECHECK_TIMEOUT_MS`,
  `HANDWRITING_MAX_PAID_RETRIES`.

## 6. Миграция существующих данных

- `HandwritingPreparation` в `PENDING / PROCESSING / NEEDS_SAMPLES /
AWAITING_CONFIRMATION` без оплаты (нет `PAID`-счёта с `HANDWRITING_SETUP`) →
  `AWAITING_PAYMENT`, кандидат и preview удалить. Список таких профилей вывести в
  миграционный отчёт до применения — решение по ним за владельцем.
- `COMPLETED` / профили `ACTIVE` не трогать; `paidAt` проставить по найденному счёту,
  если он есть.
- Для профилей, где счёт найден, — `paidAt` и `paidInvoiceId` из него.

## 7. Критерии приёмки

1. После ввода имени шрифта клиент автоматически получает PDF-шаблон.
2. Без загруженного и прошедшего предпроверку PDF оформить подготовку нельзя.
3. Пока подготовка не оплачена (оплата подтверждена администратором), JSON не
   создаётся ни ботом, ни воркером, ни операторским fallback.
4. После подтверждения оплаты генерация стартует сама, клиент получает уведомление и затем
   превью.
5. Итог — валидный SFF v1 JSON со всеми символами шаблона, сохранённый как версия
   `HandwritingAsset`; заказ, ждавший шрифт, разблокируется.
6. Повторная загрузка после оплаты не требует новой оплаты.
7. `npm run lint`, `npm test`, `python -m unittest discover -s handwriting-engine/tests`
   зелёные.

## 8. Вне рамок

- Отдельная оплата шрифта без заказа (см. п. 2, альтернатива).
- Изменение формата SFF, шаблона `HW-SFF-3.1` и алгоритма векторизации.
- Автоматический запуск производства после активации шрифта.
