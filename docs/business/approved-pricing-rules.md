# Утверждённые pricing rules

Дата решения владельца: 2026-11-13.

## Тарифы

| Код        | Название    | Цена за страницу | Включено                      |
| ---------- | ----------- | ---------------: | ----------------------------- |
| `BASIC`    | Базовый     |         `15 KGS` | `0` графических объектов      |
| `MEDICAL`  | Медицинский |         `22 KGS` | первые `3` объекта `SKETCH`   |
| `DRAFTING` | Чертёжный   |         `28 KGS` | первые `5` объектов `DRAWING` |

Bootstrap публикует эти значения через immutable `TariffVersion` и
`PricingConfigurationVersion`. Существующие версии и snapshots заказов не
изменяются.

## Графика и почерк

- `SKETCH` и `DRAWING`: `SIMPLE = 10`, `MEDIUM = 15`, `COMPLEX = 22 KGS` за
  billable-объект сверх allowance;
- Inter и Montserrat: коэффициент `1` по реальному ID системного профиля;
- новый custom-профиль без override: `handwritingCoefficients.CUSTOM_DEFAULT = 1.1`;
- подготовка custom-профиля без override:
  `customHandwritingSetupPrices.CUSTOM_DEFAULT = 0`;
- индивидуальное правило custom-профиля имеет приоритет над `CUSTOM_DEFAULT`;
- отсутствие правила не равно опубликованному нулю.

На чистой базе `quoteValidityMinutes = 60`, а rounding policy —
`HALF_UP`, scale `2`. При reconciliation действующий утверждённый срок quote,
tool/media charges, discounts и minimum order сохраняются. Неутверждённые
tool/media значения bootstrap не придумывает.

## Семантика доплат

- доплата инструмента начисляется за каждую подтверждённую категорию содержимого;
- доплата носителя начисляется один раз за заказ;
- custom handwriting setup начисляется один раз для пары user/profile и
  подтверждается оплаченным invoice snapshot;
- handwriting coefficient является множителем subtotal, а не денежной доплатой;
- Express остаётся закрыт до ручной проверки capacity.

Production-safe bootstrap запускается при старте, использует
`TELEGRAM_ADMIN_ID` как audit actor, PostgreSQL advisory lock и release marker
`catalog-bootstrap` в `SystemMetadata`.
