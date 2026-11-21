# Утверждённые pricing rules

Дата решения владельца: 2026-11-15. Это решение заменяет модель от 2026-11-13.

## Тарифы и графические объекты

| Код        | Название  | Цена/страница | Включено любых объектов | Цена следующего объекта |
| ---------- | --------- | ------------: | ----------------------: | ----------------------: |
| `BASIC`    | Базовый   |      `15 KGS` |                     `0` |                `12 KGS` |
| `MEDICAL`  | Мед       |      `20 KGS` |                     `3` |                 `8 KGS` |
| `DRAFTING` | Чертёжник |      `25 KGS` |                     `5` |                 `7 KGS` |

Объектом считается подтверждённый `SKETCH` или `DRAWING`. Allowance применяется
один раз к первым N объектам текущего анализа независимо от типа и сложности.
Новые quote используют pricing schema v3 с ценой по immutable
`tariffVersionId`; исторические schema v1/v2 и snapshots не изменяются.

## Носители и инструмент

Опубликованный стартовый ассортимент:

- `A4_SHEETS` — Листы A4, `0 KGS`;
- `A5_SHEETS` — Листы A5, `0 KGS`;
- `NOTEBOOK_48` — Тетрадь A5 на 48 листов от сервиса, `55 KGS`;
- `CLIENT_MEDIA` — носитель клиента с обязательной передачей, `10 KGS`;
- `BLUE_PEN` — Синяя ручка, `0 KGS` для `MAIN_TEXT`, `HEADINGS`, `LABELS`,
  `EMPHASIS` и `DRAWINGS`.

Нулевая цена является явным опубликованным правилом. Инструмент начисляется по
существующей семантике категорий, носитель — один раз за заказ.

## Почерк и остальные правила

- Inter и Montserrat: коэффициент `1.1`;
- `CUSTOM_DEFAULT`: коэффициент `1.0`;
- индивидуальный custom override имеет приоритет;
- разовая подготовка custom TTF: явно `0 KGS`;
- коэффициент применяется к страницам, платной графике и инструментам до
  добавления носителя;
- `quoteValidityMinutes = 60`, округление `HALF_UP`, scale `2`;
- Standard urgency: `1`; Express не публикуется до отдельного решения и
  работающей capacity policy;
- schemaVersion `3` — только Standard. Когда владелец задаёт коэффициент
  Express (не меньше `1`), черновик переводится в schemaVersion `4`:
  та же структура v3 плюс `urgencyCoefficients.EXPRESS`. Публикация v4
  включает Express для клиентов;
- minimum order, first-order и volume discounts отсутствуют.

## Публикация

Business data хранится в versioned `CATALOG_BOOTSTRAP_MANIFEST`, а не в ENV.
Railway pre-deploy выполняет `migrate deploy → catalog release → catalog verify`.
Release использует PostgreSQL advisory lock и marker
`catalog-release:2026-11-15.1`; повтор с тем же checksum является read-only no-op.

> Неутверждённый денежный параметр: будущая разовая цена подготовки собственного
> TTF. До нового решения она явно равна `0 KGS`.
