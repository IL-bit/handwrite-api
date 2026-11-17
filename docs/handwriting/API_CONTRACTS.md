# Контракты Handwriting Engine

## Python CLI

```text
worker.py health
worker.py generate-template --reference ID --output template.pdf
worker.py precheck --input submission.pdf --reference ID \
  --output-report report.json [--skip-empty-cells-check]
worker.py process --input submission.pdf --reference ID \
  --output-sff font.sff.json --output-preview preview.png \
  --output-report report.json
```

stdout содержит ровно один JSON-объект. Диагностика не должна содержать персональные данные. Exit code `0` используется для `OK`, `NEEDS_CORRECTION` и `WAITING_FOR_USER_APPROVAL`; инфраструктурная или входная fatal-ошибка возвращает non-zero и typed `errorCode`.

### `precheck` — быстрая проверка до оплаты

Рендерит каждую страницу, проверяет QR (`HWSFF|version|reference|page|total`), четыре маркера, число и порядок страниц и грубо — долю пустых клеток. **Не** извлекает glyph, не векторизует и не пишет SFF.

```json
{ "status": "OK" }
{ "status": "NEEDS_CORRECTION", "problems": [{ "page": 2, "character": null, "code": "MARKERS_NOT_FOUND" }] }
```

Коды проблем: `TEMPLATE_REFERENCE_MISMATCH`, `MARKERS_NOT_FOUND`, `PAGE_COUNT_MISMATCH` (`page: null`), `CELL_OUTSIDE_PAGE`, `TOO_MANY_EMPTY_CELLS` (`page: null`, пустых клеток > 10 %). Отчёт (`report.json`): `schemaVersion`, `templateVersion`, `reference`, `pageCount`, `expectedPageCount`, `checkedCellCount`, `emptyCellCount`, `problems`.

## TypeScript contract

`HandwritingProcessingEngine.precheck(storageKey, profileId)` — тот же безопасный запуск CLI с таймаутом `HANDWRITING_PRECHECK_TIMEOUT_MS` (по умолчанию 120 000 мс); возвращает `OK` или `NEEDS_CORRECTION` с отчётом.

`HandwritingProcessingEngine.process(storageKey, profileId)` возвращает только:

- `NEEDS_CORRECTION` с реальными page/glyph problems;
- `WAITING_FOR_USER_APPROVAL` с валидным `HandwritingAsset`, PNG и отчётом.

Неизвестный status, слишком большой artifact и invalid JSON завершаются fail-closed.

`HandwritingFontProvider.getActive(fontId)` возвращает ID asset, profile ID, version, checksum и parsed SFF. Compiler не зависит от OpenCV, PDF или Python.

## Статусы подготовки

```text
AWAITING_UPLOAD → PRECHECKING → AWAITING_PAYMENT → PENDING → PROCESSING
                      │                                 │
                      └→ NEEDS_SAMPLES ←────────────────┤
                                                        └→ AWAITING_CONFIRMATION → COMPLETED
```

- `AWAITING_UPLOAD` — шаблон отправлен (`templateSentAt`), ждём заполненный PDF; без `templateSentAt` PDF не принимается.
- `PRECHECKING` — фоновая предпроверка `precheck`.
- `AWAITING_PAYMENT` — PDF принят, ждём оплату подготовки (строка `HANDWRITING_SETUP` в счёте заказа).
- `PENDING → PROCESSING` — генерация SFF, **только при `paidAt != null`** (условие и в выборке, и в захвате задачи).
- `NEEDS_SAMPLES` — нужен новый PDF (до или после оплаты). После оплаты повторная загрузка бесплатна и после предпроверки сразу идёт в `PENDING`.
- `FAILED` — исчерпаны инфраструктурные retries или бесплатные повторы после оплаты (`HANDWRITING_MAX_PAID_RETRIES`); администратор получает `HANDWRITING_SETUP_FAILED`.

Таблица переходов — `src/modules/handwriting/handwriting-preparation-state.ts`.

Если `HANDWRITING_ENGINE_ENABLED=false`, предпроверка пропускается (fail-open только для неё): PDF сразу в `AWAITING_PAYMENT` (или `PENDING`, если уже оплачено). Генерация остаётся fail-closed.

## Оплата подготовки

`PaymentReviewService.confirm` в той же транзакции, что и `payment.confirmed.v1`, пишет outbox `handwriting.setup-paid.v1`, если в `priceSnapshot` счёта есть строка `kind = HANDWRITING_SETUP`, `ruleCode = handwriting-setup:<profileId>`. `HandwritingSetupPaymentHandler` проверяет, что счёт `PAID` и профиль принадлежит владельцу заказа, ставит `paidAt` / `paidInvoiceId` и переводит `AWAITING_PAYMENT → PENDING`. Повторное событие ничего не меняет (`paidAt` уже стоит; уведомление — ключ `handwriting-setup-paid:<profileId>:<invoiceId>`).

`revokeInvoicePayment` снимает ключ при возврате: не активированный шрифт возвращается в `AWAITING_PAYMENT`, активный не отзывается автоматически. Сейчас `InvoiceStatus.PAID` терминален, поэтому вызывающей стороны у метода пока нет.

Операторский TTF/JSON flow остаётся fallback только для оплаченной подготовки (иначе `Handwriting setup is not paid`).

## Уведомления и аудит

Клиенту: `HANDWRITING_PRECHECK_PASSED` (4 из 5, цена и «Оформить заказ»), `HANDWRITING_NEEDS_CORRECTION` (`stage: PRECHECK` или генерация), `HANDWRITING_PAYMENT_CONFIRMED` (5 из 5), `HANDWRITING_PREVIEW_READY`, `HANDWRITING_READY`. Администратору: `HANDWRITING_SETUP_FAILED`.

Аудит: `HANDWRITING_TEMPLATE_SENT`, `HANDWRITING_PRECHECK_PASSED`, `HANDWRITING_SETUP_PAID`, `HANDWRITING_ASSET_ACTIVATED`.
