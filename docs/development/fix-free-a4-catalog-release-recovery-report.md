# Free A4 catalog release recovery — implementation report

Дата: 15.11.2026 (`Asia/Bishkek`)

## Статус

| Область                                                | Статус                                                   |
| ------------------------------------------------------ | -------------------------------------------------------- |
| Код, unit/integration/e2e тесты                        | ✅ готово, все команды раздела 17 зелёные (см. ниже)     |
| `db:deploy` на реальной PostgreSQL (локальная test DB) | ✅ проверено: пустая БД → `APPLIED`, повтор → `NOOP`     |
| Фактический Railway deployment, production DB, logs    | **NOT VERIFIED** — нет доступа к Railway project/логам   |
| Реальный Telegram flow на staging (раздел 14.6)        | **NOT VERIFIED** — проверено только тестами `BotService` |
| Ротация ранее раскрытых PostgreSQL/S3 credentials      | **NOT VERIFIED** — выполняется владельцем в Railway      |

Production DB намеренно не использовалась: нет snapshot и подтверждённого
target. Секреты не запрашивались и не выводились.

## Корневая причина

### Доказано в коде (воспроизведено)

**`npm run catalog:release` в коммите `9cc24a1` не может запуститься.**

`CatalogOperationsModule` (DI-граф Pre-Deploy команд) импортировал
`CatalogBootstrapModule → CompilerModule`, а `CompilationWorkerService`
требует `PinoLogger`, который регистрирует только HTTP-приложение
(`AppModule → LoggerModule`). В результате `NestFactory.createApplicationContext`
падал на разрешении зависимостей. Так как скрипт запускался с `logger: false`
и созданием контекста вне `try`, процесс завершался с **exit code 1 без единой
строки вывода**.

Воспроизведение на собранном `dist` против чистой test DB:

```text
$ node dist/operations/catalog-release.js
exit=1          # stdout/stderr пусты
```

Следствие для Railway: если Pre-Deploy `npm run db:deploy` был настроен,
`prisma migrate deploy` проходил, а `catalog:release` молча падал. Deployment
останавливался, активной оставалась предыдущая версия с непроинициализированным
каталогом — ровно то, что видно на экранах: пустой список носителей, нет
published pricing, нет BASIC/MEDICAL/DRAFTING.

Дополнительно тот же DI-граф запускал бы в Pre-Deploy фоновые воркеры
(document processing — сразу при bootstrap, compiler и т.д.), а
`CompilerResourcesService.onApplicationBootstrap` чинил бы шрифты до `verify`,
делая verify не read-only.

### Найдено интеграционным тестом: repair с существующим черновиком

`publishPricing()` переводил `DRAFT → RETIRED`. Это нарушает CHECK
`pricing_configuration_publish_check` (RETIRED допустим только для ранее
опубликованных строк). Любой apply/repair при наличии черновика всегда
откатывался бы с ошибкой БД.

### Требует доступа к Railway (NOT VERIFIED)

Какой именно вариант из раздела 3 ТЗ произошёл в production (Pre-Deploy не
настроен / настроен и молча падал / другая БД / старый commit) — не
подтверждено: deployment details, logs и read-only inventory production DB
недоступны. По коду: при любом из вариантов с коммитом `9cc24a1` каталог не мог
быть применён Pre-Deploy командой. Код `HW-74TPGN` не проверялся.

## Что сделано

### Railway deploy contract

- `railway.json` (Config as Code): Build `npm run build:railway`, Pre-Deploy
  `npm run db:deploy`, Start `npm run start:prod`, Health `/health/ready`.
  Dockerfile не добавлялся. Применение settings в Railway: **NOT VERIFIED**.
- `src/operations/catalog-operations.module.ts` — минимальный DI-граф:
  `ConfigModule`, `DatabaseModule`, `PricingConfigurationService`,
  `CatalogBootstrapService` и facade `CompilerResourcesService` без lifecycle
  hook. Никаких воркеров в Pre-Deploy, verify — строго read-only.
- `catalog-release.ts` / `catalog-verify.ts`: создание контекста внутри
  `try`, `abortOnError: false`; при сбое — безопасный код
  `CATALOG_RELEASE_BOOT_FAILED` / `CATALOG_VERIFY_BOOT_FAILED` вместо тишины.
  Сообщение ошибки печатается только если это safe code, иначе
  `cause=UNSAFE_MESSAGE` (не допускает утечки connection string).
- Строка успеха дополнена версией прайса:
  `CATALOG_RELEASE_APPLIED release=… checksum=<prefix> pricingVersion=N`.

### Release state / marker / drift (выполнено Codex, проверено)

Состояния `NOT_APPLIED`, `HEALTHY`, `DRIFTED`, `CHECKSUM_CONFLICT`, `FAILED`;
решение принимается под advisory lock после проверки invariants. Deploy при
drift падает с `CATALOG_RELEASE_DRIFTED`. Verify выдаёт точные коды
`CATALOG_VERIFY_A4_*`, `…_TARIFFS_FAILED`, `…_MEDIA_FAILED`,
`…_BLUE_PEN_FAILED`, `…_FONTS_FAILED`, `…_PRICING_SCHEMA_FAILED`.

Доработано:

- черновик, который заменяет release, больше не нарушает constraint: его
  полный snapshot пишется в audit (`CATALOG_RELEASE_DRAFT_SUPERSEDED`), затем
  строка DRAFT удаляется; опубликованные версии по-прежнему только `RETIRED`;
- флаг `retiresDraft` в preview стал консервативным (раньше не учитывал,
  например, `A4_PRICE_MISSING`, который тоже публикует новую версию);
- последний безопасный код ошибки release/verify/repair сохраняется в
  `SystemMetadata` `catalog-release:last-error` (best-effort, не бросает).

### Telegram

- Readiness: `🔄 Проверить снова` — только `check()`; отдельные
  `🛠 Применить/Восстановить catalog release` с preview и
  `✅ Применить` / `✖️ Отмена`; `📝 Открыть черновик` для draft-only A4.
- **Новый экран `🧾 Диагностика catalog release`** (раздел 15): release и
  checksum сборки, состояние, marker (release/checksum/applied/repaired),
  результат verify (точный код), опубликованная и draft версии, сводка
  readiness, последний safe error code, список кодов отличий, кнопки
  `✔️ Выполнить verify` (read-only) и `🛠 Предпросмотр …`.
- Ошибки `CATALOG_RELEASE_CHECKSUM_CONFLICT`, `…_INSPECTION_FAILED`,
  `CATALOG_RELEASE_FAILED` ведут в диагностику; добавлен
  `CATALOG_DRAFT_NOT_FOUND`. Сбой repair логируется структурированно
  (update ID, actor, release, action, safe code, checksum prefix).

### Ручной wizard и черновик (раздел 9.1)

Раньше при существующем черновике wizard просто падал с
`CATALOG_UNRELATED_DRAFT_REQUIRED`. Теперь перед созданием бот показывает:

- версию черновика и сводный diff по разделам прайса (`правила носителей: +1`,
  `цены тарифов: ~1` …);
- `📝 Продолжить текущий черновик`;
- `➕ Добавить позицию в текущий черновик` — позиция создаётся, её цена
  записывается в существующий draft **без публикации**; результат:
  «Сохранено в черновик — клиенты ещё не видят»;
- `✖️ Отменить создание` — ничего не сохраняется, draft не меняется.

Сервис: `CatalogPricingAdminService.createTool/createMedia` получили
`target: 'PUBLISH' | 'DRAFT'`. `PUBLISH` при наличии draft по-прежнему
отказывает (чужие изменения не публикуются неявно). Новая позиция, ожидающая
публикации в draft, даёт в readiness `WARNING`, а не `BLOCKING`, чтобы не
блокировать весь магазин (канонические коды остаются `BLOCKING`).

Статусы жизненного цикла показываются на всех экранах: `Не сохранено`,
`Сохранено в черновик — клиенты ещё не видят`, `Опубликовано — доступно
клиентам`, `Неактивно — скрыто от клиентов`.

### Нулевая цена (раздел 10)

Ревизия `src/` (кроме spec): денежные значения проверяются только через
`=== undefined` / `??` / `Decimal.isZero()`; конструкций `if (price)`,
`!price`, `Boolean(price)`, `price || fallback` нет. Тестами подтверждено:
`0.00` нормализуется в `"0"`, published `"0.00"` для A4 признаётся корректным,
`"5"` → `CATALOG_VERIFY_A4_PRICE_NOT_ZERO`.

## Доказательства на реальной PostgreSQL (локальная test DB)

Контейнер `postgres:16-alpine`, БД `handwrite_test` на `127.0.0.1`.

Пустая БД, `npm run db:deploy` дважды:

```text
All migrations have been successfully applied.
CATALOG_RELEASE_APPLIED release=2026-11-15.1 checksum=397cb1f6351c pricingVersion=1
CATALOG_VERIFY_OK release=2026-11-15.1 checksum=397cb1f6351c
# повтор
CATALOG_RELEASE_NOOP release=2026-11-15.1 checksum=397cb1f6351c pricingVersion=1
CATALOG_VERIFY_OK release=2026-11-15.1 checksum=397cb1f6351c
```

Published pricing v1 (schema 3), `mediaPrices` по database ID:

```text
A4_SHEETS    active  "0"
A5_SHEETS    active  "0"
NOTEBOOK_48  active  "55"
CLIENT_MEDIA active  "10"
```

Drift через реальные команды (A4 `is_active=false`):

```text
catalog:release → CATALOG_RELEASE_DRIFTED   exit=1
catalog:verify  → CATALOG_VERIFY_A4_INACTIVE exit=1
system_metadata catalog-release:last-error = {code: CATALOG_VERIFY_A4_INACTIVE, operation: deploy-verify, …}
```

Недоступная БД: `CATALOG_RELEASE_FAILED`, exit 1 (Prisma печатает только
host:port, без пароля).

## Тесты

Новые/обновлённые:

- `test/catalog-release.integration-spec.ts` (DI-граф Pre-Deploy):
  пустая/текущая БД → A4 `id → "0"`; marker drift → `DRIFTED`, точный verify
  code, repair, повторный repair = no-op; **ненулевая published цена A4** →
  `A4_PRICE_INVALID`, repair новой версией, старая версия сохранена как
  `RETIRED` со значением `"5"`, повтор = no-op; **draft-only A4** →
  `A4_PRICE_DRAFT_ONLY`, preview `retiresDraft`, repair, snapshot черновика в
  audit, после — ни одной A4-проблемы. Проходит повторно на той же БД.
- `bot.service.spec.ts`: выбор при существующем draft (diff, 3 кнопки,
  `createMedia` не вызывается); add-to-draft; прямая публикация без draft;
  `Проверить снова` не вызывает release/repair; `PUBLISHED_PRICING_REQUIRED`
  → кнопка release, без «Состояние изменилось»; экран диагностики.
- `catalog-bootstrap.service.spec.ts`: `verifyCode`, `"0.00"`, marker missing,
  `recordFailure` не пишет небезопасный текст и не бросает, `diagnostics`.
- `catalog-pricing-admin.service.spec.ts`: публикация новой версией,
  add-to-draft без публикации, исчезнувший draft.
- `catalog-readiness.service.spec.ts`: draft-only новая позиция = WARNING,
  позиция без цены = BLOCKING, корректный A4 без проблем.

## Команды раздела 17

| Команда                         | Результат                               |
| ------------------------------- | --------------------------------------- |
| `npm run prisma:generate`       | ✅ (в составе `build:railway`)          |
| `npm run prisma:migrate:deploy` | ✅ test DB: 16 migrations applied       |
| `npm run catalog:release`       | ✅ test DB: `APPLIED`, затем `NOOP`     |
| `npm run catalog:verify`        | ✅ test DB: `CATALOG_VERIFY_OK`         |
| `npm run format:check`          | ✅                                      |
| `npm run lint`                  | ✅                                      |
| `npm test`                      | ✅ 53 suites, 214 tests                 |
| `npm run test:integration`      | ✅ 8 suites, 15 tests                   |
| `npm run test:e2e`              | ✅ 3 suites, 14 tests                   |
| `npm run build:railway`         | ✅                                      |
| `npm run security:secrets`      | ✅ No supported secret signatures found |

Migrations/release запускались только против локальной `handwrite_test`.

## Что осталось владельцу (NOT VERIFIED)

1. Сделать snapshot production БД.
2. В Railway проверить, что сервис читает `railway.json` (или вручную задать
   Pre-Deploy `npm run db:deploy`), и что backend и проверка используют одну
   PostgreSQL reference.
3. Redeploy этого коммита. Ожидаемый лог Pre-Deploy:
   `CATALOG_RELEASE_APPLIED … pricingVersion=N` и `CATALOG_VERIFY_OK …`.
   Если вместо этого `CATALOG_RELEASE_DRIFTED` — открыть в Telegram
   «🩺 Readiness → 🧾 Диагностика catalog release», посмотреть diff и
   выполнить `🛠 Восстановить` → `✅ Применить`, затем redeploy (должен дать
   `NOOP + VERIFY_OK`).
4. Пройти Telegram flow раздела 14.6 (обычный клиент выбирает
   «Листы A4 · без доплаты», quote с нулевой доплатой A4).
5. Ротировать ранее раскрытые PostgreSQL/S3 credentials.

## ENV

Новых ENV не добавлено, `CATALOG_INITIAL_*` не возвращались. Railway
variables не менялись.
