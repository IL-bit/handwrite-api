# Утверждённые pricing rules

Дата фиксации: 2026-11-10.

## Подтверждено владельцем

| Правило               | Значение                  | Статус                   |
| --------------------- | ------------------------- | ------------------------ |
| Базовый тариф `BASIC` | `10 KGS` за renderer page | подтверждено исходным ТЗ |

Цена не зашита в сервис и не публикуется seed-ом. Администратор должен создать immutable `TariffVersion`, добавить её ID и decimal value в draft pricing configuration, настроить остальные обязательные технические правила, проверить checksum и отдельно опубликовать версию.

## Не утверждено и выключено

- `MEDICAL`, `DRAFTING`, allowances и drawing prices;
- tool и media charges;
- preset/custom handwriting coefficients и setup charge;
- volume/first-order discounts, minimum order и stacking;
- promo policy и limits;
- KGS rounding policy;
- quote validity period;
- urgency surcharge и capacity approval process.

В production database версия прайса не создаётся и не публикуется автоматически. Отсутствующий компонент rules выключен; если включённый map не содержит выбранный catalog ID, расчёт завершается ошибкой, а не нулевой ценой.
