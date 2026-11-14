# Отчёт: сквозное исправление создания заказа

Дата: 14.11.2026.

## Корневые причины

- UI носителей связывал бизнес-тип с двумя строковыми `code`, фильтровал уже загруженный каталог второй раз и мог показать экран без валидных кнопок.
- Выбранные тариф, носитель и шрифт жили в `BotSession.flowData` дольше допустимого и терялись при рестарте или старом callback.
- Express был безусловно запрещён в pricing, не имел versioned-коэффициента и защищённой reservation мощности.
- Рисунки проверялись при расчёте, но стабильная очередь оценок и клиентское продолжение отсутствовали.
- Снятие handwriting hold не создавало нового надёжного сигнала production worker; оплаченный заказ мог остаться без initial job.
- Карточки заказа и производственная очередь не давали достаточных действий для штатного восстановления.

## Изменения

- Добавлена миграция `20261114100000_order_creation_end_to_end`: тип носителя, состояния bot FSM, capacity reservations/reviews, индексы, связи и безопасный backfill.
- `Order.mediaTypeId`, `tariffVersionId` и `handwritingProfileId` сохраняются сразу с ownership, optimistic locking, проверкой опубликованного каталога и инвалидацией quote/capacity.
- `MediaType.kind` отделён от произвольного `code`; callback использует ID. Явная опубликованная цена `0` валидна. Неоднозначный старый носитель классифицируется кнопкой администратора.
- Рисунки получают стабильные `PROPOSED` оценки. Администратор выбирает тип и сложность кнопками, повтор безопасен, клиент уведомляется после последней оценки.
- Pricing schema v2 хранит `STANDARD=1` и публикуемый владельцем `EXPRESS>=1`. Quote содержит строку `URGENCY`, коэффициент и snapshot capacity.
- Реальный DB estimator учитывает страницы, рисунки, инструменты, очередь, активные reservations и intake тетради. Reservation создаётся под глобальной PostgreSQL advisory lock и повторной оценкой внутри защищённого участка. При `UNAVAILABLE`/`REQUIRES_REVIEW` создаётся один ручной запрос.
- Quote, invoice и подтверждение оплаты требуют живую подходящую reservation; срок оплаты ограничен сроком reservation. После подтверждения reservation становится `CONSUMED`.
- Смена параметров или DOCX освобождает reservation и отменяет pending capacity review.
- Снятие handwriting hold атомарно пишет `order.production-hold-released.v1`. Production worker обрабатывает событие идемпотентно; reconciliation восстанавливает `PAID` без hold и initial job.
- Intake тетради использует `MediaType.kind`, а не legacy enum заказа.
- Resume resolver строится по данным заказа. Карточка повторно открывает анализ, оплату, статус шрифта и выдачу после рестарта; старые мутационные callbacks не меняют завершённый шаг.
- Админская production-карточка позволяет кнопками запустить компиляцию, создать/обновить NC с VERIFIED profile, подтвердить безопасный старт, начать/завершить операции и завершить run. Slash-команды сохранены как аварийный интерфейс.

## Целевая FSM

```text
CREATED / CONFIGURING
  -> tariff -> media -> DOCX -> analysis
  -> drawing assessment (если требуется)
  -> handwriting -> tools -> deadline -> urgency
  -> capacity reservation/manual review
  -> quote -> invoice -> payment review
  -> WAITING_FOR_HANDWRITING | PAID
  -> QUEUED -> IN_PRODUCTION -> READY
  -> delivery -> COMPLETED
```

`BotSession` хранит только текущий UI-шаг. Бизнес-выборы, analysis, quote, invoice, reservation, hold, production и delivery восстанавливаются из БД.

## Доступность носителя

Носитель показывается, если он активен, имеет явный `kind` и ключ в `mediaPrices` последней опубликованной pricing-конфигурации. `code` остаётся техническим идентификатором и не определяет поведение. Draft-цена не публикует носитель, а строка цены `0` отображается как вариант без доплаты.

## Срочность и capacity

Estimator возвращает воспроизводимый snapshot и ближайшее время завершения. Перед фиксацией выполняется повторная оценка под транзакционной advisory lock; одна активная reservation на заказ дополнительно защищена partial unique index. Express допускается только для готового пользовательского шрифта и опубликованного коэффициента. При недостижимом сроке клиент принимает ближайшую дату одной кнопкой; при недоступности estimator решение принимает администратор с аудитом и уведомлением клиента.

## Восстановление и handwriting hold

После рестарта бот читает текущий заказ и связанные записи, а не полагается на `flowData`. Готовность custom handwriting в одной транзакции снимает hold и создаёт outbox-событие. Consumer вызывает `ensureInitialForPaidOrder`; периодическая reconciliation закрывает редкий разрыв, если событие ранее не дошло.

## Тесты

Добавлены и обновлены проверки:

- произвольный media `code`, typed `kind`, опубликованный ноль и отсутствие draft-only варианта;
- urgency line/coefficient и запрет Express без опубликованного коэффициента;
- повторное использование reservation, дедупликация manual review и повторная оценка после advisory lock;
- hold-release consumer и reconciliation оплаченного заказа;
- stale/resume Telegram flow и persisted selections.

Результаты команд:

| Команда                    | Результат                                 |
| -------------------------- | ----------------------------------------- |
| `npm run prisma:generate`  | PASS                                      |
| `npx prisma validate`      | PASS                                      |
| `npm run format:check`     | PASS                                      |
| `npm run lint`             | PASS                                      |
| `npm test`                 | PASS — 51 suite, 185 tests                |
| `npm run build`            | PASS                                      |
| `npm run security:secrets` | PASS                                      |
| `npm run test:integration` | BLOCKED — `TEST_DATABASE_URL` отсутствует |
| `npm run test:e2e`         | BLOCKED — `TEST_DATABASE_URL` отсутствует |

Integration/e2e bootstrap завершился fail-closed до тестов, как и должен: окружение не содержит выделенной локальной PostgreSQL `handwrite_test`. Миграция не применялась к неизвестной или production-like БД.

## Действие владельца

Перед публикацией pricing schema v2 владелец должен в админском wizard задать единственное неугадываемое бизнес-значение — коэффициент `EXPRESS`. Для полной DB-проверки окружения также требуется безопасный `TEST_DATABASE_URL` на отдельную `handwrite_test`.
