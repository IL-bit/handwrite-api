# Производственная очередь

## Принцип

Очередь должна сначала выполнять обещанные сроки, затем учитывать срочность и ожидание, а стоимость использовать только как слабый tie-breaker, если владелец это подтвердит. Сложность влияет на duration/capacity, но не повышает приоритет сама по себе.

## Рекомендуемая сортировка

Вместо непрозрачного единственного `PriorityScore` применяется лексикографический порядок:

1. `manualRank` администратора, если задан;
2. просроченные и близкие дедлайны по slack: `deadline - now - estimatedDuration`;
3. оплаченный service class (`EXPRESS` перед `STANDARD`) в рамках обещанных условий;
4. aging bucket по времени ожидания, чтобы обычный заказ постепенно поднимался;
5. меньшее время выполнения как ограниченный tie-breaker для загрузки окна;
6. `queuedAt`, затем стабильный ID.

Для UI можно показывать объяснимый score, но решение должно сопровождаться reason fields: deadline risk, waiting age, manual override. Если бизнес всё же требует числовой формулы, веса хранятся в versioned config и тестируются на сценариях starvation.

## Учет смены инструмента

Batching одинаковых инструментов разрешён только среди заказов одного deadline/aging класса и не может нарушать обещанный срок. Смена инструмента входит в estimated duration. Администратор видит последовательность страниц и pause points.

## Пересчёт

Очередь пересчитывается при новой оплате, изменении estimate/deadline, завершении/ошибке job и ручной команде. Уже `PRINTING` job автоматически не переставляется.

## Состояния job

```text
QUEUED -> COMPILING -> READY_TO_PRINT -> PRINTING -> FINISHED
             |              |              `-> FAILED
             `-> FAILED     `-> FAILED
```

Повторная печать — новый `ProductionJob`, а не возврат завершённой записи назад. Manual override хранит автора, причину и время.

## Реализация

Read model сортирует только `QUEUED | COMPILING | READY_TO_PRINT` без `paymentHold`. Deadline сначала делится на overdue/at-risk (окно 6 часов)/normal, затем учитываются service class, 24-часовой aging bucket, ограниченный shortest-job tie-breaker, `queuedAt` и public ID. Цена заказа в comparator отсутствует. `manualRank` требует непустую причину и optimistic version; `PRINTING` не пересортируется.

Stage 9 assignment создаётся только для конкретного active device с совпадающей verified profile. После execution lock lease/heartbeat timeout не возвращает job в очередь. Reprint после неизвестного физического результата создаётся только явным reconciliation решением.
