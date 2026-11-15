# CODEX — исправить сохранение носителей и инструментов и внедрить канонический deploy seed

## 0. Статус и приоритет

- Тип: техническое задание на реализацию.
- Дата бизнес-решения: 15.11.2026, `Asia/Bishkek`.
- Приоритет: `P0`.
- Проект: HandWrite KGZ, NestJS + Prisma + PostgreSQL + Telegram.
- Развёртывание: Railway через Railpack, без Dockerfile.

После выполнения чистый deploy обязан сам создать готовый к заказам каталог и опубликованный прайс. Созданные администратором носители и инструменты должны действительно сохраняться, активироваться и становиться видимыми клиенту после успешного подтверждения.

## 1. Роль исполнителя

Работай как Senior/Staff Backend Engineer. Сначала изучи существующие `CatalogAdminService`, `CatalogPricingAdminService`, `CatalogBootstrapService`, `CatalogReadinessService`, pricing engine, Telegram wizard, Prisma schema и миграции.

Не создавай второй каталог, второй pricing engine или отдельную систему seed. Исправь существующие модули и убери дублирование источников истины.

Следуй `AGENTS.md`, KISS, DRY, SOLID без лишних абстракций и модульному монолиту NestJS.

## 2. Подтверждённые причины текущей поломки

Нельзя считать задачу решённой, если просто ещё раз изменить текст ответа бота.

### 2.1. Bootstrap зависит от необязательных ENV

Сейчас `CatalogBootstrapService.initialCatalogDefinition()` строит только один инструмент и один носитель из набора `CATALOG_INITIAL_*`.

Если все переменные отсутствуют, метод возвращает `null`. На чистой БД это оставляет каталог без инструментов и носителей либо приводит к блокирующей ошибке. Канонический ассортимент не описан в manifest.

### 2.2. Создание через админку не означает доступность клиенту

Текущий wizard:

1. создаёт `Tool` или `MediaType` неактивным;
2. пишет цену только в draft прайса;
3. требует отдельно открыть карточку;
4. отдельно активировать сущность;
5. отдельно проверить draft;
6. отдельно опубликовать прайс.

Для владельца кнопка называется «Создать и добавить в прайс», но после успеха клиент позицию не видит. Это вводящий в заблуждение контракт интерфейса.

### 2.3. Ошибка цены может быть скрыта

`CatalogPricingAdminService` перехватывает любую ошибку `setToolCharges()`/`setMediaPrice()` и возвращает состояние `CREATED_PRICE_PENDING_RETRY`. Сущность уже остаётся в БД, а цена может отсутствовать. Исходная причина ошибки теряется.

### 2.4. Wizard ручки покрывает не все категории

Prisma enum содержит:

- `MAIN_TEXT`;
- `HEADINGS`;
- `LABELS`;
- `EMPHASIS`;
- `DRAWINGS`.

Однако `SUPPORTED_TOOL_PRICING_CATEGORIES` содержит только `MAIN_TEXT`, `HEADINGS`, `EMPHASIS`. Поэтому даже созданная ручка способна не пройти readiness или не подойти документу с labels/drawings.

### 2.5. Текущая схема рисунков не поддерживает новую финансовую модель

Сейчас:

- allowance ограничен одним типом `SKETCH` либо `DRAWING`;
- цены рисунков глобальны по `type:complexity`;
- цена не зависит от тарифа.

Новая утверждённая модель требует:

- allowance на любые графические объекты;
- одинаковую цену для любой сложности внутри конкретного тарифа;
- разные цены сверх лимита для разных тарифов.

### 2.6. Runtime bootstrap и deploy migration смешаны

Начальные коммерческие данные не должны молча пересобираться на каждом старте приложения. В то же время новый deploy должен гарантированно применить миграции и release данных до запуска новой версии backend.

## 3. Единственная утверждённая финансовая модель

Этот раздел заменяет старые значения `15/22/28`, глобальную матрицу `10/15/22`, системный коэффициент `1` и custom coefficient `1.1` во всех bootstrap/business-документах.

Денежная единица — `KGS`. Все значения хранятся как `Decimal`/десятичные строки, не `number`.

### 3.1. Тарифы

| Код        | Название  | Цена за страницу |           Включено в один заказ | Доплата за каждый объект сверх лимита |
| ---------- | --------- | ---------------: | ------------------------------: | ------------------------------------: |
| `BASIC`    | Базовый   |         `15` сом |   `0` рисунков/эскизов/чертежей |                              `12` сом |
| `MEDICAL`  | Мед       |         `20` сом |  первые `3` графических объекта |                               `8` сом |
| `DRAFTING` | Чертёжник |         `25` сом | первые `5` графических объектов |                               `7` сом |

Правила:

- графическим объектом считается подтверждённый `SKETCH` или `DRAWING`;
- сложность `SIMPLE`, `MEDIUM`, `COMPLEX` не меняет цену в этой модели;
- allowance применяется ко всем типам графики в порядке объектов текущего анализа;
- allowance считается один раз на заказ, не на страницу и не отдельно по типу;
- после замены DOCX allowance и расчёт строятся заново по текущему analysis;
- старый quote не пересчитывается задним числом;
- исторические `TariffVersion`, `PriceQuote` и `Invoice` не изменяются.

### 3.2. Носители

| Код            | Отображаемое имя  | Операционный тип  | Доплата один раз за заказ | Нужна передача от клиента         |
| -------------- | ----------------- | ----------------- | ------------------------: | --------------------------------- |
| `A4_SHEETS`    | Листы A4          | `SEPARATE_SHEETS` |                   `0` сом | нет                               |
| `A5_SHEETS`    | Листы A5          | `SEPARATE_SHEETS` |                   `0` сом | нет                               |
| `NOTEBOOK_48`  | Тетрадь 48 листов | `SEPARATE_SHEETS` |                  `55` сом | нет, тетрадь предоставляет сервис |
| `CLIENT_MEDIA` | Носитель клиента  | `CLIENT_NOTEBOOK` |                  `10` сом | да                                |

Дополнительные правила:

- `NOTEBOOK_48` — стандартная тетрадь формата A5, 48 листов, предоставляемая сервисом;
- `CLIENT_MEDIA` требует согласования и подтверждения физического приёма до производства;
- бесплатный носитель обязан иметь явную опубликованную цену `0`;
- отсутствие цены не равно нулю;
- display name можно изменить, но стабильный `code` после создания не меняется;
- callback и связи заказа используют ID, а не сравнение строкового `code`.

### 3.3. Инструменты

Начальный ассортимент содержит один инструмент:

| Код        | Название    | Тип   | Цвет  | Доплата |
| ---------- | ----------- | ----- | ----- | ------: |
| `BLUE_PEN` | Синяя ручка | `PEN` | Синий | `0` сом |

Для `BLUE_PEN` создать явную опубликованную цену `0` для всех категорий:

- `MAIN_TEXT`;
- `HEADINGS`;
- `LABELS`;
- `EMPHASIS`;
- `DRAWINGS`.

Ручка активна после deploy seed и доступна для каждой найденной категории документа.

### 3.4. Почерки

| Вид                                    | Коэффициент |
| -------------------------------------- | ----------: |
| Inter                                  |       `1.1` |
| Montserrat                             |       `1.1` |
| Собственный почерк конкретного клиента |       `1.0` |

Правила:

- системный коэффициент применяется к стоимости страниц, платных рисунков и инструментов до добавления носителя;
- носитель не умножается на коэффициент почерка;
- чужой custom-профиль недоступен;
- индивидуальный override конкретного custom-профиля имеет приоритет над `CUSTOM_DEFAULT`;
- `CUSTOM_DEFAULT = 1.0`;
- разовая подготовка custom-почерка пока имеет явную начальную цену `0` сом, потому что отдельная сумма владельцем не утверждена;
- `0` для подготовки является временным явным бизнес-значением, а не отсутствием правила;
- в отчёте после реализации отдельно напомнить владельцу: если подготовка TTF должна быть платной, нужно утвердить конкретную разовую сумму и опубликовать новую pricing version.

### 3.5. Остальные правила цены

Для чистого deploy:

- `currency = KGS`;
- `quoteValidityMinutes = 60`;
- `roundingPolicy = HALF_UP`, scale `2`;
- Standard urgency coefficient = `1`;
- Express не показывать клиенту до отдельного утверждения коэффициента и работающей capacity policy;
- minimum order отсутствует;
- first-order discount отсутствует;
- volume discounts отсутствуют;
- скрытых доплат нет;
- цена инструмента и носителя начисляется один раз согласно существующей семантике line items;
- каждая бесплатная позиция всё равно отображается в breakdown как `0`/«без доплаты».

## 4. Изменение pricing schema

Реализуй новую схему правил, не пытаясь втиснуть модель в старую глобальную матрицу.

Предпочтительный минимальный формат:

```json
{
  "schemaVersion": 3,
  "drawingPricePerExtraByTariffVersion": {
    "<basicTariffVersionId>": "12",
    "<medicalTariffVersionId>": "8",
    "<draftingTariffVersionId>": "7"
  }
}
```

Допустимо другое название поля, если оно типизировано и однозначно. Не хранить цену по display name или tariff code внутри immutable quote; snapshot должен ссылаться на конкретный `tariffVersionId`.

### 4.1. Allowance `ANY`

Добавь поддержку allowance для любых рисунков:

- предпочтительно расширить `IncludedDrawingType` значением `ANY`;
- `BASIC`: `includedDrawingCount=0`, type отсутствует;
- `MEDICAL`: `includedDrawingType=ANY`, count `3`;
- `DRAFTING`: `includedDrawingType=ANY`, count `5`.

Pricing engine должен сначала исключить первые N любых подтверждённых графических объектов, затем начислить тарифную цену за каждый оставшийся объект.

### 4.2. Совместимость

- Старые published pricing versions продолжают валидироваться своей schema version.
- Старые quote/invoice рассчитывать повторно не нужно.
- Новые quote используют только новую published version.
- Не удалять `drawingPricesByTypeAndComplexity` из старых JSON.
- После миграции новый валидатор обязан отклонять неизвестные поля и неполные tariff mappings.

## 5. Канонический manifest

Перенеси все утверждённые стартовые значения в один versioned `CATALOG_BOOTSTRAP_MANIFEST`:

- `release`, например `2026-11-15.1`;
- три тарифа;
- четыре носителя;
- одну синюю ручку и пять нулевых category prices;
- Inter/Montserrat `1.1`;
- `CUSTOM_DEFAULT = 1.0`;
- custom setup `0`;
- quote validity и rounding;
- Standard urgency `1`;
- checksum всего manifest.

Manifest является источником начального release, а не постоянным механизмом перезаписи ручных настроек при каждом старте.

Удалить логику, при которой набор стартовых tool/media собирается из `CATALOG_INITIAL_*`.

## 6. Deploy pipeline без Docker

`prisma generate` не создаёт данные, а только генерирует Prisma Client. `prisma migrate deploy` применяет schema migrations. Начальный каталог должен применяться отдельной идемпотентной release-командой.

### 6.1. Package scripts

Добавь или приведи к эквивалентному виду:

```json
{
  "scripts": {
    "build:railway": "npm run prisma:generate && npm run build",
    "catalog:release": "node dist/operations/catalog-release.js",
    "catalog:verify": "node dist/operations/catalog-verify.js",
    "db:deploy": "npm run prisma:migrate:deploy && npm run catalog:release && npm run catalog:verify"
  }
}
```

Не создавать Dockerfile.

### 6.2. Railway settings

Настроить service:

- Build Command: `npm run build:railway`;
- Pre-Deploy Command: `npm run db:deploy`;
- Start Command: `npm run start:prod`;
- Healthcheck: `/health/ready`;
- разумный Pre-Deploy Timeout, например 300 секунд.

Railway выполняет pre-deploy после build и до запуска новой версии, внутри private network и с service variables. Ненулевой exit code должен остановить deploy. Это штатное место для migration/seed, а не start command: [Railway Pre-Deploy Command](https://docs.railway.com/deployments/pre-deploy-command), [Railpack](https://docs.railway.com/builds/railpack).

В проекте сейчас нет Railway config-as-code. Не добавлять устаревающий `railway.json` только ради этой задачи. Настройки внести в Railway dashboard и точно продублировать в `docs/deployment/railway-deployment.md`. Если проект позже перейдёт на Railway Infrastructure as Code, перенести туда те же команды отдельной задачей.

### 6.3. Поведение ошибки

- Migration failure останавливает deploy.
- Catalog release failure останавливает deploy.
- Verify failure останавливает deploy.
- Новая версия backend не стартует с наполовину применённым catalog release.
- Команда не ждёт пользовательского ввода.
- Используется PostgreSQL advisory lock.
- Повторный запуск после успеха — no-op.
- Параллельный запуск даёт тот же результат.

## 7. Release и миграция существующей БД

### 7.1. До изменений

1. Проверить target database и environment.
2. Сделать Railway backup/snapshot.
3. Сохранить read-only inventory:
   - текущие тарифы и версии;
   - active tools/media;
   - published/draft pricing versions и checksums;
   - незавершённые orders/quotes/invoices;
   - `SystemMetadata` release marker.
4. Не печатать `DATABASE_URL` и секреты.

### 7.2. Schema migration

Создать Prisma migration для:

- `IncludedDrawingType.ANY`;
- только тех дополнительных ограничений/индексов, которые действительно нужны новой модели;
- без удаления исторических полей и данных.

### 7.3. Data release

Release выполняется ровно один раз по `release + manifestChecksum`:

1. Upsert канонических tariff roots по enum code.
2. Создать новые `TariffVersion` со значениями `15/20/25` и allowances `0/3/5`.
3. Атомарно закрыть предыдущие текущие версии общей датой `effectiveAt`.
4. Upsert четыре media по стабильному code.
5. Установить канонические поля этих четырёх media и активировать их как явное решение владельца текущего release.
6. Upsert `BLUE_PEN`, установить канонические поля и активировать.
7. Проверить реальные system profile IDs и active asset checksums Inter/Montserrat.
8. Создать новую published pricing version с новыми tariff version IDs и правилами этого ТЗ.
9. Сохранить старую published version как `RETIRED`, не изменяя JSON.
10. Не удалять пользовательские media/tools/handwriting rules.
11. Записать `AdminAuditEvent` для каждой изменённой канонической сущности и общего release.
12. Записать новый `SystemMetadata` marker только после успешной транзакции.

Для dirty DB это не обычный startup reconcile, а явный owner-approved коммерческий release. Поэтому разрешено обновить перечисленные канонические codes ровно один раз. Любые другие пользовательские позиции и исторические версии не менять.

### 7.4. Повторный запуск

Если marker и checksum совпадают, команда выполняет read-only verification и ничего не обновляет:

- `updatedAt` не меняется;
- новые версии не создаются;
- опубликованный прайс не дублируется;
- audit events не дублируются;
- ручные изменения после release не откатываются.

Новый коммерческий набор в будущем применяется только новым manifest release.

## 8. Исправление создания и сохранения через админку

### 8.1. Честный UX

Заменить вводящий в заблуждение default flow.

Основная кнопка:

- `✅ Создать, активировать и опубликовать`.

После её успешного ответа позиция обязана:

- существовать в БД;
- быть активной;
- иметь явные правила цены для всех требуемых ключей;
- входить в новую published pricing version;
- возвращаться клиентским query;
- отображаться в карточке админа с фактической ценой.

Дополнительный advanced-вариант допустим:

- `Сохранить неактивным`.

Он должен явно говорить, что клиент позицию не увидит. Не делать его default.

### 8.2. Транзакционность

Refactor `CatalogPricingAdminService` так, чтобы операция create/activate/publish была одной application-level транзакцией:

1. проверить admin guard;
2. нормализовать и валидировать input;
3. проверить operation id/idempotency;
4. создать либо найти сущность по code;
5. проверить конфликт неизменяемых полей;
6. создать pricing draft из текущей published version;
7. записать явные цены;
8. валидировать все catalog references;
9. активировать сущность;
10. опубликовать новую pricing version;
11. записать audit event;
12. commit;
13. после commit повторно прочитать позицию тем же query, которым пользуется клиент.

Если любой пункт падает, не должно оставаться новой сущности без цены или цены без сущности.

Не перехватывать `catch {}` без сохранения безопасного error code. Пользователь получает понятную ошибку и кнопку retry, логи — redacted cause/error code.

### 8.3. Idempotency

- Двойное нажатие не создаёт две сущности или две published versions.
- Повтор того же Telegram update возвращает результат первой операции.
- Один operation ID нельзя использовать с другим payload.
- Конфликт code показывает существующую карточку и предлагает редактирование.

### 8.4. Редактирование

Для существующих tool/media добавить понятный wizard:

- текущие значения показаны заранее;
- на каждом поле есть `Оставить без изменений`/`Далее`;
- code не редактируется;
- изменение цены создаёт новую pricing version;
- изменение display metadata не ломает исторические quote snapshots;
- после сохранения карточка показывает значения, заново прочитанные из БД;
- кнопка `Назад` не теряет уже введённые данные;
- кнопка `Отменить` не применяет частичные изменения.

### 8.5. Полный набор категорий инструмента

Убрать частичный список из трёх категорий. Один общий source должен использоваться:

- в wizard;
- validation;
- readiness;
- pricing config;
- клиентском выборе;
- compiler.

Для текущего enum это все пять категорий. Добавление новой enum-категории в будущем должно заставлять тест/compile-time exhaustive check упасть, а не молча оставить её без цены.

## 9. Readiness и проверка результата

`CatalogReadinessService` после release должен доказать:

- ровно три канонических tariff roots активны;
- их текущие версии имеют `15/20/25`;
- allowances равны `0/3/5` и используют `ANY` для Med/Чертёжник;
- все четыре канонических media активны;
- published media prices равны `0/0/55/10`;
- `BLUE_PEN` активна;
- все пять её category prices явно равны `0`;
- Inter/Montserrat active, имеют валидный asset и коэффициент `1.1`;
- custom default coefficient равен `1.0`;
- custom setup явно равен `0`;
- current published pricing schema поддерживается;
- Standard order готов.

Readiness не должен требовать Express для обычного заказа.

`catalog:verify` использует тот же domain verifier, но работает как CLI:

- `0` — все invariants выполнены;
- non-zero — deploy останавливается;
- в stdout только безопасные коды ошибок, release и checksum prefix;
- никаких секретов и полного JSON прайса.

## 10. Обязательные проверки расчёта

Добавь unit и integration проверки с точным breakdown.

### 10.1. Базовый

Две страницы, один рисунок любой сложности, системный шрифт, синяя ручка, A4:

```text
Страницы: 2 × 15 = 30
Рисунок: 1 × 12 = 12
Промежуточно: 42
Inter/Montserrat: 42 × 1.1 = 46.20
Ручка: +0
Носитель: +0
Итого: 46.20 KGS
```

### 10.2. Мед

Две страницы, четыре любых графических объекта, системный шрифт, A5:

```text
Страницы: 2 × 20 = 40
Первые 3 рисунка: включены
Четвёртый: +8
Промежуточно: 48
Системный шрифт: 48 × 1.1 = 52.80
Носитель: +0
Итого: 52.80 KGS
```

### 10.3. Чертёжник

Две страницы, шесть любых графических объектов, системный шрифт, тетрадь 48 листов:

```text
Страницы: 2 × 25 = 50
Первые 5 рисунков: включены
Шестой: +7
Промежуточно: 57
Системный шрифт: 57 × 1.1 = 62.70
Тетрадь: +55
Итого: 117.70 KGS
```

### 10.4. Собственный почерк

Та же конфигурация без системного множителя:

- custom coefficient `1.0` не меняет subtotal;
- setup line item явно `0`, пока не утверждена другая цена;
- носитель добавляется после коэффициента;
- повторный заказ с уже оплаченной подготовкой не добавляет setup повторно.

## 11. Автоматические тесты

### 11.1. Deploy seed

- clean database → migrate deploy → catalog release → verify;
- все counts, values и published rules точны;
- второй запуск не меняет БД;
- два параллельных запуска не создают дубли;
- release failure откатывает всю транзакцию;
- verify failure возвращает non-zero;
- dirty DB сохраняет пользовательские catalog items;
- текущий коммерческий release создаёт новые immutable tariff/pricing versions;
- старые quote/invoice остаются воспроизводимыми.

### 11.2. Admin create/save

- создать бесплатный tool через публичный Telegram callback flow;
- после success tool активен и виден клиенту;
- создать media с ценой `0` и с ненулевой ценой;
- после success media активен и виден клиенту;
- ошибка publication не оставляет частичную сущность;
- двойной callback идемпотентен;
- конфликт code не перезаписывает чужие данные;
- редактирование цены публикует новую version;
- cancel не сохраняет часть wizard;
- restart между шагами восстанавливает wizard;
- все пять tool categories имеют цену.

### 11.3. Реальный сценарий

На выделенной тестовой PostgreSQL:

1. применить migrations и release;
2. запустить backend;
3. открыть админский каталог;
4. проверить четыре носителя и одну ручку;
5. создать дополнительный тестовый носитель кнопками;
6. убедиться, что клиент сразу видит его;
7. создать заказ по каждому из трёх тарифов;
8. получить три quote из раздела 10;
9. перезапустить backend;
10. убедиться, что каталог, цены и manual item не изменились.

Прямой вызов service method вместо Telegram/public entrypoint не считается полной проверкой.

## 12. ENV — обязательный итог

### 12.1. Новых pricing ENV не добавлять

Цены и ассортимент — versioned business data, а не секреты и не infrastructure config. Они находятся в manifest/БД.

### 12.2. Удалить устаревшие ENV

После внедрения release удалить из кода, validation, `.env.example`, owner checklist и Railway Variables:

```text
CATALOG_INITIAL_TOOL_CODE
CATALOG_INITIAL_TOOL_DISPLAY_NAME
CATALOG_INITIAL_TOOL_TYPE
CATALOG_INITIAL_TOOL_COLOR
CATALOG_INITIAL_TOOL_VARIANT
CATALOG_INITIAL_TOOL_MAIN_TEXT_PRICE_KGS
CATALOG_INITIAL_TOOL_HEADINGS_PRICE_KGS
CATALOG_INITIAL_TOOL_LABELS_PRICE_KGS
CATALOG_INITIAL_TOOL_EMPHASIS_PRICE_KGS
CATALOG_INITIAL_TOOL_DRAWINGS_PRICE_KGS
CATALOG_INITIAL_MEDIA_CODE
CATALOG_INITIAL_MEDIA_DISPLAY_NAME
CATALOG_INITIAL_MEDIA_PRICE_KGS
```

Сделать удаление безопасно:

1. сначала deploy версии, которая их больше не читает;
2. проверить `catalog:verify` и `/health/ready`;
3. затем удалить переменные из Railway;
4. повторно deploy и проверить каталог.

### 12.3. Существующие обязательные ENV

Сохранить:

- `DATABASE_URL` через Railway reference;
- `TELEGRAM_ADMIN_ID` как audit actor текущей схемы;
- Telegram/storage/payment/worker variables, которые реально используются другими модулями.

Секреты не включать в manifest, миграции или отчёт.

## 13. Документация

Обновить и убрать противоречия минимум в:

- `docs/business/approved-pricing-rules.md`;
- `docs/deployment/railway-deployment.md`;
- `docs/deployment/owner-env-checklist.md`;
- `docs/architecture/modules.md`;
- `docs/development/implementation-status.md`.

Старые цены должны быть явно помечены как заменённые решением от 15.11.2026 либо удалены из документов, описывающих текущую конфигурацию.

Исторические audit/report файлы не переписывать: они фиксируют состояние на момент аудита.

## 14. Команды проверки

```bash
npm run prisma:generate
npm run prisma:migrate:deploy
npm run catalog:release
npm run catalog:verify
npm run format:check
npm run lint
npm test
npm run test:integration
npm run test:e2e
npm run build:railway
npm run security:secrets
```

Integration/E2E запускать только против выделенной тестовой БД с fail-closed защитой target. Не использовать production DB.

## 15. Критерии приёмки

- [ ] Чистый deploy без ручной настройки создаёт три тарифа `15/20/25`.
- [ ] Allowance равен `0/3/5` для любых графических объектов.
- [ ] Доплата сверх allowance равна `12/8/7` по выбранному тарифу.
- [ ] Создаются и активируются A4, A5, тетрадь 48 листов и носитель клиента.
- [ ] Их цены равны `0/0/55/10` и опубликованы.
- [ ] Создаётся активная синяя ручка с нулём для всех пяти категорий.
- [ ] Inter и Montserrat имеют коэффициент `1.1`.
- [ ] Custom default имеет коэффициент `1.0` и setup `0`.
- [ ] Повторный release ничего не дублирует и не откатывает ручные изменения.
- [ ] Admin create/save после success делает позицию доступной клиенту.
- [ ] При ошибке нет сущности без цены или цены без сущности.
- [ ] Цена `0` считается полноценным правилом.
- [ ] Клиентский список использует ID/kind, а не жёсткие code comparisons.
- [ ] Quote-примеры из раздела 10 совпадают до копейки.
- [ ] Railway pre-deploy выполняет migrate → release → verify.
- [ ] Ошибка любого шага останавливает deploy.
- [ ] Dockerfile не добавлен.
- [ ] Устаревшие `CATALOG_INITIAL_*` удалены после безопасного deploy.
- [ ] Документация не содержит старую модель как актуальную.
- [ ] Все проверки раздела 14 зелёные.

## 16. Запрещённые псевдоисправления

Задача не считается выполненной, если:

- данные добавлены только в тестовый fixture;
- записи созданы вручную SQL-командой;
- bootstrap по-прежнему требует `CATALOG_INITIAL_*`;
- бот пишет «успешно», но позиция остаётся inactive/draft-only;
- цена `0` отфильтровывается как falsy;
- добавлены только три tool categories;
- рисунки по-прежнему используют глобальную цену, не связанную с тарифом;
- существующие тарифные версии изменены на месте;
- seed запускается только при локальном `prisma db push`;
- catalog release выполняется после старта новой версии и ошибка не блокирует deploy;
- catch скрывает реальную ошибку;
- тест вызывает service напрямую и не проверяет клиентский query;
- для решения добавлен Dockerfile.

## 17. Итоговый отчёт реализации

После выполнения создать:

`docs/development/fix-catalog-persistence-and-deploy-seed-report.md`

В отчёте указать:

- подтверждённые корневые причины;
- миграции и backfill;
- фактический manifest release/checksum prefix;
- созданные tariff/media/tool/font rules;
- как теперь работает admin create/save;
- Railway build/pre-deploy/start commands;
- какие ENV удалены и в каком порядке их удалить в Railway;
- результаты clean/dirty/idempotency tests;
- результаты трёх контрольных quote;
- результаты команд раздела 14;
- что осталось владельцу решить.

Отдельно крупно написать единственный неутверждённый денежный параметр: будущая разовая цена подготовки собственного TTF. До нового решения она явно равна `0` сом.
