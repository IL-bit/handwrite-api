# Handwriting Engine — архитектура

## Решение

Handwriting Engine остаётся частью модульного монолита. Telegram handler только принимает PDF и создаёт долговечную задачу в `HandwritingPreparation`. Тяжёлая обработка выполняется фоновым worker-циклом и отдельным Python-процессом.

```text
Telegram: имя шрифта → персональный PDF-шаблон (templateSentAt)
                    ↓
AutomatedHandwritingService → private Storage (CLIENT_PDF)
                    ↓
     PRECHECKING: worker.py precheck (QR, маркеры, страницы)
                    ↓
     AWAITING_PAYMENT — счёт заказа со строкой HANDWRITING_SETUP
                    ↓
     admin подтверждает оплату → outbox handwriting.setup-paid.v1
                    ↓
     HandwritingSetupPaymentHandler: paidAt, AWAITING_PAYMENT → PENDING
                    ↓
       HandwritingProcessingEngine → worker.py process
                    ↓
       quality report + SFF + PNG preview
                    ↓
          подтверждение пользователя
                    ↓
        ACTIVE HandwritingAsset → Compiler (заказ разблокирован)
```

**Правило: нет `paidAt` — нет генерации.** `processNext` выбирает и захватывает задачи только с `paidAt IS NOT NULL`, поэтому даже вручную выставленный `PENDING` без оплаты не превращается в SFF. Операторский fallback (`acceptTtf`, `acceptEngineeringAsset`) тоже требует `paidAt`.

Отдельный брокер сообщений для MVP не нужен: PostgreSQL уже хранит статус, число попыток, `availableAt` и `lockedAt`. После перезапуска задача со старым lock снова забирается worker-ом. Захват выполняется условным `updateMany`, поэтому два экземпляра приложения не должны обработать одну версию одновременно.

## Границы ответственности

- `AutomatedHandwritingService` — пользовательский сценарий, отправка шаблона, предпроверка, статусы, ownership, публикация asset и снятие production hold.
- `HandwritingSetupPaymentHandler` — превращает подтверждённую оплату строки `HANDWRITING_SETUP` в ключ генерации (`paidAt`).
- `handwriting-preparation-state.ts` — единая таблица переходов статусов подготовки.
- `HandwritingProcessingEngine` — безопасный запуск фиксированного Python CLI, временный workspace и проверка результата.
- `worker.py` — PDF rasterization, QR/marker alignment, извлечение glyph, skeletonization, SFF и preview.
- `HandwritingFontProvider` — независимое чтение активной версии для compiler.
- `StoragePort` — приватные исходники, candidate SFF и preview; локальный диск Railway не является source of truth.

Старый `CustomHandwritingService` оставлен как операторский fallback для нестандартных случаев. Клиентский Telegram flow использует автоматизированный сервис.

## Fail-closed

Профиль не становится `ACTIVE`, пока обязательные glyph отсутствуют, геометрия не проходит TypeScript validator или клиент не подтвердил preview. Заказ может ожидать профиль, но compiler и `.nc` недоступны до появления активного versioned asset.

## Ограничение первой версии

Статическое изображение не содержит реального времени и направления движения ручки. Worker детерминированно восстанавливает порядок по графу skeleton и ближайшим концам. При неоднозначных развилках форма сохраняется, но фактический порядок штрихов автора не гарантируется. Такие случаи должны отклоняться quality gate или передаваться оператору; нельзя автоматически обещать идеальное воспроизведение без набора реальных acceptance-сканов и теста на плоттере.
