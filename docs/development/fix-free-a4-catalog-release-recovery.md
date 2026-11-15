# CODEX — исправить бесплатный A4, применение catalog release и восстановление каталога

## 0. Статус задания

- Тип: техническое задание на исправление.
- Дата: 15.11.2026, `Asia/Bishkek`.
- Приоритет: `P0`.
- Область: catalog release, pricing publication, media admin wizard, readiness, Railway deploy.
- Бизнес-правило: `Листы A4` бесплатны для клиента, их опубликованная доплата строго равна `0 KGS`.

Это задание дополняет `fix-catalog-persistence-and-deploy-seed.md`. Не переписывай финансовую модель и не возвращай старые цены.

## 1. Итоговая цель

После исправления:

1. Railway deploy сам применяет migrations, catalog release и verify;
2. в пустой и существующей БД присутствует активный `A4_SHEETS`;
3. published pricing содержит `mediaPrices[<A4 database id>] = "0"`;
4. readiness считает A4 полностью настроенным;
5. клиент видит `Листы A4 · без доплаты`;
6. выбор A4 сохраняется в заказе;
7. quote содержит строку A4 с суммой `0`, но итог не увеличивается;
8. администратору не нужно вручную создавать A4 или «достраивать» неизвестный draft;
9. кнопка восстановления действительно запускает безопасный release/repair;
10. при ошибке бот показывает точную причину и действие, а не общее «Состояние изменилось».

## 2. Что видно на приложенных экранах

### 2.1. Каталог носителей пуст

Админский список показывает «Носителей пока нет». Значит, канонический seed с четырьмя носителями не был успешно применён к фактической БД, подключённой к backend.

### 2.2. Readiness сообщает одновременно несколько блокеров

На момент проверки отсутствуют или не соответствуют release:

- published pricing;
- действующий BASIC;
- полный набор BASIC/MEDICAL/DRAFTING;
- цены и allowances тарифов;
- доступный носитель;
- канонический `A4_SHEETS` с ценой `0`.

Это не локальная проблема одного A4. База находится до применения catalog release либо release завершился ошибкой/применился к другой БД.

### 2.3. Ручной wizard откатывает создание

Администратор вводит:

- `A4_SHEETS`;
- `A4 лист`;
- `0`.

После подтверждения бот отвечает общей ошибкой «Состояние изменилось», а список остаётся пустым.

Текущая подтверждённая причина в коде:

- `CatalogPricingAdminService.createMedia()` создаёт media внутри транзакции;
- затем `publishCatalogChange()` требует уже существующий `PUBLISHED` pricing;
- если published pricing отсутствует, выбрасывается `PUBLISHED_PRICING_REQUIRED`;
- транзакция откатывает создание media;
- `knownErrorResponse()` превращает любой `ConflictException` в общее сообщение «Состояние изменилось».

Поэтому запись не «теряется» после создания — она вообще не фиксируется, потому что базовый прайс не инициализирован.

### 2.4. Завершение draft маскирует только часть проблемы

После ручной публикации draft проблема с каким-то носителем может исчезнуть, потому что появляется опубликованная ссылка `mediaPrices[id]`. Это не доказывает применение канонического release:

- тарифы остаются неверными;
- schema version может быть старой;
- системные коэффициенты остаются неверными;
- остальные канонические носители и BLUE_PEN могут отсутствовать;
- новый deploy может снова попасть в то же состояние.

### 2.5. Кнопка восстановления не выполняет заявленное действие

Readiness показывает кнопку с подписью `🔄 Повторить catalog release`, но `repairAction` указывает на `admin:catalog:readiness`. Нажатие лишь повторно читает состояние и не вызывает `CatalogBootstrapService.reconcile()`.

Это вводящий в заблуждение интерфейс и должно быть исправлено.

## 3. Что необходимо проверить до изменения кода

На текущем Railway deployment собрать безопасную диагностику без вывода секретов:

1. commit SHA запущенного deployment;
2. фактические Build, Pre-Deploy и Start commands;
3. присутствует ли `npm run db:deploy` в Pre-Deploy;
4. вывод pre-deploy только по безопасным кодам:
   - `prisma migrate deploy`;
   - `CATALOG_RELEASE_APPLIED` или `CATALOG_RELEASE_NOOP`;
   - `CATALOG_VERIFY_OK`;
5. подключены ли backend и ручная проверка к одной и той же PostgreSQL service/reference;
6. применена ли migration `20261115120000_catalog_release_v3`;
7. есть ли `SystemMetadata` marker `catalog-release:2026-11-15.1`;
8. есть ли published/draft/retired pricing versions;
9. есть ли canonical tariff/tool/media rows;
10. какой безопасный error code был записан для обращения `HW-74TPGN`.

Не печатать:

- `DATABASE_URL`;
- пароль PostgreSQL;
- Telegram token;
- S3 access/secret keys;
- полный pricing JSON с приватными идентификаторами в публичный лог.

В итоговом отчёте указать подтверждённый вариант:

- Pre-Deploy не был настроен;
- Pre-Deploy не запускался;
- migration/release/verify завершился ошибкой;
- release применился к другой БД;
- marker существует, но данные повреждены;
- deployment работает со старым commit;
- другая доказанная причина.

Не писать «скорее всего» без проверки deployment logs и БД.

## 4. Каноническое состояние A4

Единственно корректное состояние:

```text
MediaType.code = A4_SHEETS
MediaType.displayName = Листы A4
MediaType.kind = SEPARATE_SHEETS
MediaType.requiresMeeting = false
MediaType.isActive = true
MediaType.metadata.format = A4
PublishedPricing.mediaPrices[MediaType.id] = "0"
```

Важно:

- значение хранится строкой/`Decimal`, не boolean;
- `"0"` — полноценное правило цены;
- `undefined`, отсутствующий ключ и `null` не означают бесплатно;
- draft `"0"` ещё не доступен клиенту;
- только published `"0"` делает A4 доступным;
- нулевую строку нельзя проверять через truthiness (`if (price)`/`!price`);
- в UI отображать `Без доплаты`, но в snapshot хранить точное `0`.

## 5. Исправить Railway deploy contract

### 5.1. Обязательная последовательность

Railway service должен использовать:

```text
Build:      npm run build:railway
Pre-Deploy: npm run db:deploy
Start:      npm run start:prod
Health:     /health/ready
```

`db:deploy`:

```text
prisma migrate deploy
→ catalog:release
→ catalog:verify
```

Ненулевой exit code любого шага останавливает deployment. Backend с неподготовленной БД не должен становиться новой активной версией.

### 5.2. Проверяемый лог

Успешный pre-deploy обязан закончиться строками безопасного формата:

```text
CATALOG_RELEASE_APPLIED release=2026-11-15.1 checksum=<prefix>
CATALOG_VERIFY_OK release=2026-11-15.1 checksum=<same-prefix>
```

Для повторного deploy допустимо:

```text
CATALOG_RELEASE_NOOP ...
CATALOG_VERIFY_OK ...
```

`NOOP` допустим только после реальной проверки invariants, а не только по наличию marker.

### 5.3. Не запускать seed после старта

Не возвращать mutating bootstrap в `onApplicationBootstrap`. Runtime может периодически проверять readiness, но коммерческий release применяется в Pre-Deploy или через явный подтверждённый repair.

Dockerfile не добавлять.

## 6. Исправить marker и drift

Сейчас `CatalogBootstrapService.reconcile()` до проверки данных читает marker и сразу возвращает `changed=false`. Если marker есть, а catalog/pricing повреждены, release не восстанавливает их.

Реализуй явную модель состояния release:

- `NOT_APPLIED` — marker отсутствует;
- `HEALTHY` — marker/checksum совпадают, все canonical invariants выполнены;
- `DRIFTED` — marker правильный, но данные не соответствуют manifest;
- `CHECKSUM_CONFLICT` — тот же release key содержит другой checksum;
- `FAILED` — данные невозможно проверить.

Алгоритм deploy:

1. взять advisory lock;
2. определить release state внутри блокировки;
3. если `HEALTHY` — no-op;
4. если `NOT_APPLIED` — применить release;
5. если `DRIFTED` — завершить deploy ошибкой `CATALOG_RELEASE_DRIFTED`, не выдавать ложный no-op;
6. если `CHECKSUM_CONFLICT` — остановить deploy;
7. после commit выполнить verify.

Алгоритм явного repair:

1. доступен только ADMIN из allowlist;
2. сначала показать diff без изменения БД;
3. запросить подтверждение;
4. исправить только canonical codes/правила текущего release;
5. не удалять пользовательские позиции;
6. повторно использовать уже корректные tariff versions вместо создания лишних версий;
7. создать новую version только для действительно неверного тарифа/прайса;
8. сохранить исторические quote/invoice/pricing versions;
9. записать audit events;
10. выполнить verify;
11. показать результат человеку.

Repair должен быть идемпотентным: второй запуск сразу после успеха ничего не меняет.

## 7. Сделать настоящую кнопку catalog release

### 7.1. Разделить действия

В readiness должны существовать разные callbacks:

- `🔄 Проверить снова` — только read-only `readiness.check()`;
- `🛠 Применить catalog release` — для `NOT_APPLIED`;
- `🛠 Восстановить catalog release` — для `DRIFTED`;
- `📝 Открыть черновик` — если проблема действительно только в draft;

Нельзя использовать один `ADMIN_CATALOG_READINESS` для действий с разным смыслом.

### 7.2. Подтверждение

Перед mutating action показать:

- release;
- checksum prefix;
- какие тарифы будут созданы/обновлены;
- какие носители будут созданы/активированы;
- какие цены будут опубликованы;
- что A4/A5 останутся бесплатными;
- будет ли draft переведён в retired;
- что исторические заказы не изменятся.

Кнопки:

- `✅ Применить`;
- `✖️ Отмена`.

### 7.3. Результат

После успеха показать:

- release applied/repaired;
- новую pricing version;
- `A4: активно, без доплаты`;
- `A5: активно, без доплаты`;
- `Тетрадь 48: +55 сом`;
- `Носитель клиента: +10 сом`;
- `Синяя ручка: без доплаты`;
- readiness status;
- кнопку открыть клиентский preview каталога.

## 8. Убрать циклическую зависимость ручного создания

### 8.1. Канонический каталог создаётся release-командой

Если published pricing отсутствует, generic wizard создания media/tool не должен пытаться заменить начальный release.

При создании `A4_SHEETS`, `A5_SHEETS`, `NOTEBOOK_48`, `CLIENT_MEDIA` или `BLUE_PEN` вручную:

- если release не применён — объяснить, что это системная стартовая позиция;
- предложить настоящую кнопку `Применить catalog release`;
- не просить повторно вводить код, название и цену;
- не создавать частичную запись.

### 8.2. Понятная ошибка вместо общего conflict

Добавить безопасное сопоставление error codes:

| Error code                              | Текст                                                           | Действие                   |
| --------------------------------------- | --------------------------------------------------------------- | -------------------------- |
| `PUBLISHED_PRICING_REQUIRED`            | Сначала примените стартовый каталог и прайс                     | Применить release          |
| `CATALOG_RELEASE_MARKER_MISSING`        | Стартовый catalog release не применён                           | Применить release          |
| `CATALOG_RELEASE_DRIFTED`               | Данные отличаются от утверждённого release                      | Показать diff/repair       |
| `CATALOG_RELEASE_CHECKSUM_CONFLICT`     | Release marker повреждён или относится к другой сборке          | Открыть диагностику        |
| `CATALOG_POST_COMMIT_VISIBILITY_FAILED` | Сохранение завершилось, но позиция не видна клиентскому запросу | Диагностика + retry verify |
| `OPERATION_ID_PAYLOAD_CONFLICT`         | Повторено старое действие с другими данными                     | Начать новый wizard        |
| invalid/stale draft                     | Черновик требует завершения или отмены                          | Открыть draft              |

Не показывать пользователю внутренний stack trace. Администратору показывать request ID и конкретную безопасную причину.

## 9. Явно показать жизненный цикл draft

Сейчас владелец вынужден угадывать, почему после «достройки черновика» носитель появляется.

В каждом экране показывать один из статусов:

- `Не сохранено`;
- `Сохранено в черновик — клиенты ещё не видят`;
- `Опубликовано — доступно клиентам`;
- `Неактивно — скрыто от клиентов`;
- `Ошибка публикации`.

### 9.1. Нельзя молча публиковать чужие изменения

Если при создании дополнительного media/tool уже существует unrelated draft:

- не добавлять сущность и не публиковать весь draft автоматически;
- показать, какие изменения уже ждут публикации;
- предложить:
  - `Продолжить текущий черновик`;
  - `Добавить позицию в текущий черновик`;
  - `Отменить создание`;
- перед публикацией показать общий diff;
- не терять и не скрывать существующие изменения.

Канонический release имеет отдельный workflow и не зависит от ручного draft.

## 10. Проверить нулевую цену по всей цепочке

Добавь одну общую семантику: `undefined = нет правила`, `"0" = бесплатное правило`.

Проверить:

1. Telegram input `0` проходит normalization.
2. `Prisma.Decimal('0')` проходит validation.
3. Manifest checksum включает `priceKgs: "0"`.
4. Release записывает `mediaPrices[A4.id] = "0"`.
5. Pricing validator не удаляет нулевой ключ.
6. Published JSON после serialize/deserialize сохраняет строку `"0"`.
7. Readiness использует `=== undefined`, а не truthiness.
8. `CatalogQueryService.listPricedMediaTypes()` возвращает A4 с `priceKgs: "0"`.
9. Admin list показывает A4.
10. Client media selection показывает `Листы A4 · без доплаты`.
11. Callback выбирает A4 по database ID.
12. Order сохраняет `mediaTypeId`.
13. Quote создаёт `MEDIA` line item с `0.00`.
14. Итог quote не увеличивается.
15. Invoice snapshot сохраняет тот же breakdown.
16. Перезапуск backend ничего не меняет.

Найти и устранить любые проверки вида:

```ts
if (price) {
}
if (!price) {
}
Boolean(price);
price || fallback;
```

для денежных значений, где `0` допустим.

## 11. Readiness должен объяснять точное состояние A4

Разделить причины:

### `A4_MEDIA_MISSING`

Строки `A4_SHEETS` нет в БД.

Действие: применить/восстановить release.

### `A4_MEDIA_INACTIVE`

Строка есть, но `isActive=false`.

Действие: repair release с preview.

### `A4_PRICE_MISSING`

Активный A4 есть, но в published pricing нет ключа по его ID.

Действие: repair release либо публикация подготовленного canonical draft.

### `A4_PRICE_DRAFT_ONLY`

В published нет, но в draft есть `"0"`.

Текст: «A4 сохранён как бесплатный, но изменения ещё не опубликованы».

Действие: открыть общий diff и опубликовать.

### `A4_PRICE_INVALID`

Published значение не равно `0`.

Текст: «По утверждённой модели A4 должен быть бесплатным».

Действие: repair с preview.

### `A4_READY`

Активен, kind корректен, published price `0`. Не показывать проблему.

Общее сообщение `CANONICAL_MEDIA_INVALID` можно оставить для других media, но для A4 администратор должен получать точную причину.

## 12. Исправить проверку release marker

`catalog:verify` обязан проверять не только marker и общий `ready`, но и выдавать безопасные отдельные error codes:

```text
CATALOG_VERIFY_TARIFFS_FAILED
CATALOG_VERIFY_A4_MISSING
CATALOG_VERIFY_A4_INACTIVE
CATALOG_VERIFY_A4_PRICE_MISSING
CATALOG_VERIFY_A4_PRICE_NOT_ZERO
CATALOG_VERIFY_MEDIA_FAILED
CATALOG_VERIFY_BLUE_PEN_FAILED
CATALOG_VERIFY_FONTS_FAILED
CATALOG_VERIFY_PRICING_SCHEMA_FAILED
```

Не объединять всё в неразборчивое `CATALOG_VERIFY_FAILED` без подробностей. В логах разрешены codes и checksum prefixes, но не секреты.

## 13. Восстановление текущей БД

Исполнять только после backup.

### Шаг 1. Read-only inventory

Зафиксировать:

- текущий deployment SHA;
- migration list;
- release marker;
- tariffs/versions;
- media/tools и active flags;
- pricing versions/status/checksum;
- наличие draft;
- open catalog issues.

### Шаг 2. Определить состояние

- Если migration не применена — исправить Pre-Deploy и redeploy.
- Если marker отсутствует — применить release.
- Если marker есть и состояние drifted — запустить подтверждённый repair.
- Если backend использует другую БД — исправить Railway variable reference, затем заново проверить; не копировать данные вслепую.
- Если есть draft — сохранить его snapshot в audit, показать владельцу diff и только затем retire/merge.

### Шаг 3. Применить

Применение должно создать/исправить весь canonical набор одним действием:

- BASIC `15`, allowance `0`, extra `12`;
- MEDICAL `20`, allowance `ANY/3`, extra `8`;
- DRAFTING `25`, allowance `ANY/5`, extra `7`;
- A4 `0`;
- A5 `0`;
- notebook 48 `55`;
- client media `10`;
- BLUE_PEN `0` для пяти категорий;
- Inter/Montserrat `1.1`;
- custom default `1.0`, setup `0`;
- pricing schema version 3, Standard only.

### Шаг 4. Проверить

1. `npm run catalog:verify`;
2. `/health/ready` возвращает `200`;
3. readiness в Telegram не содержит blocking issues;
4. admin media list содержит четыре canonical media;
5. client order показывает A4/A5;
6. тестовый quote с A4 имеет media `0`;
7. повторный deploy даёт `NOOP + VERIFY_OK`;
8. повторный readiness остаётся зелёным.

## 14. Обязательные автоматические тесты

### 14.1. Пустая БД

```text
migrate deploy
→ catalog release
→ catalog verify
→ app start
→ client catalog query
```

Проверить A4 active и published `0` без ручного draft.

### 14.2. БД без published pricing

- generic wizard объясняет необходимость release;
- настоящая release action создаёт published schema 3;
- A4 появляется;
- нет общего «Состояние изменилось».

### 14.3. Draft-only A4

- published не содержит A4;
- draft содержит `A4.id: "0"`;
- readiness возвращает `A4_PRICE_DRAFT_ONLY`;
- публикация делает A4 доступным;
- повторная проверка не сообщает проблему.

### 14.4. Marker drift

- marker текущий;
- удалить published A4 price или деактивировать A4;
- обычный deploy не выдаёт ложный `NOOP/OK`;
- verify падает с точным code;
- repair preview показывает изменение;
- repair восстанавливает `0`;
- второй repair — no-op.

### 14.5. Нулевая цена

Покрыть unit/integration/E2E:

- parsing `0`, `0.0`, `0.00`;
- canonical normalization в `0`;
- JSON round trip;
- query visibility;
- Telegram label;
- quote line item;
- invoice snapshot;
- повторный restart.

### 14.6. Реальный Telegram flow

На staging:

1. открыть readiness;
2. нажать настоящую кнопку release/repair;
3. подтвердить preview;
4. получить success summary;
5. открыть media list;
6. начать заказ обычным пользователем;
7. выбрать `Листы A4 · без доплаты`;
8. пройти до quote;
9. убедиться, что доплата A4 равна нулю.

Прямой вызов service method не заменяет этот сценарий.

## 15. Ошибки и наблюдаемость

Для каждой mutating catalog операции логировать структурированно:

- request/update ID;
- actor user ID без Telegram token;
- operation ID;
- release;
- action;
- safe result/error code;
- pricing version;
- checksum prefix.

Не логировать полный callback payload с секретами, env, документы и платёжные данные.

Админский экран диагностики должен показывать:

- deployment/release state;
- marker release/checksum prefix;
- current published pricing version;
- draft version, если есть;
- canonical readiness summary;
- последний safe release error code;
- кнопки verify/preview repair.

## 16. ENV и Railway

Новых ENV для этого исправления не требуется.

Не возвращать `CATALOG_INITIAL_*`. Канонический A4 и его цена `0` находятся в versioned manifest/БД.

Нужно проверить не ENV-значение, а Railway setting:

```text
Pre-Deploy Command = npm run db:deploy
```

Если его нет, добавить в Railway service settings. После этого сделать redeploy и сохранить безопасный фрагмент лога в отчёте.

Существующие раскрытые ранее PostgreSQL/S3 credentials должны быть ротированы и передаваться только через Railway Variables/References.

## 17. Команды проверки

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

Запускать migrations/release только против подтверждённой staging/test DB либо production после snapshot и явного согласования deployment.

## 18. Критерии приёмки

- [ ] Подтверждена точная причина текущего Railway-состояния.
- [ ] Pre-Deploy реально запускает `db:deploy`.
- [ ] Пустая БД получает canonical catalog без ручного draft.
- [ ] A4 создаётся release-командой, а не вручную.
- [ ] A4 активен и имеет published price `0`.
- [ ] `0` нигде не трактуется как отсутствие цены.
- [ ] Клиент видит A4 как бесплатный.
- [ ] Quote и invoice содержат A4 с нулевой доплатой.
- [ ] Readiness не показывает ошибку для корректного A4.
- [ ] Draft-only и published состояния различаются в UI.
- [ ] Кнопка release/repair действительно изменяет БД после подтверждения.
- [ ] Кнопка «Проверить снова» ничего не изменяет.
- [ ] Marker не может скрыть drift.
- [ ] Repair идемпотентен.
- [ ] Generic wizard не падает общей ошибкой при отсутствии published pricing.
- [ ] Никакие исторические quote/invoice не переписаны.
- [ ] Повторный deploy даёт `NOOP` только при здоровом состоянии.
- [ ] Все команды раздела 17 зелёные.
- [ ] Dockerfile не добавлен.

## 19. Что не считается исправлением

- вручную создать A4 в Telegram и не исправить deploy;
- завершить текущий draft и не исправить release;
- добавить `price || 0`;
- скрыть readiness issue;
- изменить label на «бесплатно», не публикуя правило `0`;
- записать `0` только в draft;
- оставить A4 inactive;
- нажать кнопку, которая лишь обновляет экран;
- вручную исправить production БД SQL-запросом без migration/release/audit;
- объявить успех по unit-тесту без реального Telegram flow;
- добавить Dockerfile.

## 20. Итоговый отчёт

После реализации создать:

`docs/development/fix-free-a4-catalog-release-recovery-report.md`

В отчёте указать:

- фактическую корневую причину текущего сбоя;
- был ли настроен Railway Pre-Deploy;
- применённые migration/release;
- состояние marker до и после;
- pricing version до и после;
- безопасный diff canonical catalog;
- доказательство `A4.id → "0"` в published pricing;
- скрин/описание admin media list;
- скрин/описание клиентского выбора A4;
- контрольный quote с нулевой доплатой;
- результаты marker drift/repair/idempotency tests;
- результаты команд раздела 17;
- были ли изменения ENV.

Если исправление не проверено на фактической Railway DB и через клиентский Telegram flow, отчёт обязан писать `NOT VERIFIED`, а не «готово».
