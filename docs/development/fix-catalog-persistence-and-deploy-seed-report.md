# Отчёт: catalog persistence и deploy seed

Дата: 2026-11-15 (`Asia/Bishkek`).

## Результат

Внедрён канонический catalog release `2026-11-15.1`, checksum prefix
`397cb1f6351c`. Runtime больше не создаёт коммерческие данные. Railway
pre-deploy должен атомарно выполнить migration, release и domain verification.

Подтверждённые причины исходной ошибки:

- стартовые tool/media зависели от необязательных `CATALOG_INITIAL_*`;
- админский wizard создавал inactive entity и менял только draft;
- ошибка сохранения цены скрывалась partial-success состоянием;
- wizard использовал три категории вместо пяти;
- глобальная drawing matrix не поддерживала тарифные цены и allowance `ANY`;
- startup reconcile был смешан с deploy migration.

## Schema и data release

Миграция `20261115120000_catalog_release_v3` добавляет
`IncludedDrawingType.ANY`, не удаляя исторические значения и JSON fields.
Pricing validator сохраняет поддержку schema v1/v2; schema v3 принимает только
`drawingPricePerExtraByTariffVersion`, отклоняет глобальную drawing matrix,
неизвестные fields и неполное соответствие tariff version IDs.

Manifest публикует:

- BASIC `15`, allowance `0`, extra `12`;
- MEDICAL `20`, allowance `ANY/3`, extra `8`;
- DRAFTING `25`, allowance `ANY/5`, extra `7`;
- A4 `0`, A5 `0`, NOTEBOOK_48 `55`, CLIENT_MEDIA `10`;
- BLUE_PEN `0` для всех пяти `ContentCategory`;
- Inter/Montserrat `1.1`, `CUSTOM_DEFAULT = 1.0`, custom setup `0`;
- quote validity `60`, `HALF_UP/2`, Standard urgency `1`, без Express и скидок.

Release использует serializable transaction и PostgreSQL advisory lock. Он
создаёт новые immutable tariff/pricing versions, закрывает предыдущие текущие
версии общей датой, активирует только перечисленные канонические codes,
сохраняет пользовательские catalog items/rules, пишет audit events и последним
создаёт `SystemMetadata` marker. Повтор с совпавшими release/checksum выполняет
только чтение; CLI затем всё равно запускает verification.

## Admin create/save

Основная кнопка теперь называется «Создать, активировать и опубликовать».
Tool/media creation, пять tool prices или media price, activation, validation,
pricing publication, audit и operation marker выполняются одной serializable
transaction. PostgreSQL advisory lock и `catalog-operation:<operationId>` дают
идемпотентность повторного Telegram callback; другой payload с тем же ID
отклоняется. Ошибка публикации пробрасывается и откатывает transaction —
partial-success/catch больше нет. После commit выполняется повторное чтение тем
же client query. Конфликт stable code открывает существующую карточку.

Карточки tool/media ведут в единый edit wizard: code не редактируется, текущие
name/type/color-or-kind/price показаны до изменения, на шагах есть «Оставить без
изменений», а подтверждение обновляет metadata, активирует item и публикует новую
pricing version той же атомарной операцией. Отмена не применяет промежуточные
значения; session сохраняет введённые шаги до подтверждения или отмены.

## Deploy

- Build Command: `npm run build:railway`;
- Pre-Deploy Command: `npm run db:deploy`;
- Start Command: `npm run start:prod`;
- Healthcheck: `/health/ready`;
- рекомендуемый initial Pre-Deploy Timeout: `300s`.

`db:deploy` выполняет `prisma migrate deploy → catalog:release →
catalog:verify`; ненулевой exit code останавливает deploy. Dashboard Railway в
этой рабочей сессии не изменялся: не было доступа к проекту Railway.

Все `CATALOG_INITIAL_*` удалены из runtime config, validation и `.env.example`.
После успешного первого deploy и проверки readiness владелец должен удалить их
из Railway Variables, повторно deploy и проверить каталог.

## Проверки

- `prisma:generate`: успешно с локальным non-production placeholder URL;
- production build: успешно;
- unit: `52 suites`, `190 tests` — успешно;
- контрольные quote: BASIC `46.20`, MEDICAL `52.80`, DRAFTING `117.70`;
- custom coefficient/setup: `1.0` и явная строка `0.00` — успешно;
- dedicated PostgreSQL `migrate/release/verify`, integration и e2e: не
  запускались, потому что `TEST_DATABASE_URL` не задан;
- реальный Telegram/Railway smoke и clean/dirty/parallel database evidence:
  требуют выделенную PostgreSQL и credentials;
- LibreOffice smoke: не запускался, `soffice` отсутствует.

Перед production deploy обязательны target check, Railway backup/snapshot и
read-only inventory из ТЗ. Production `DATABASE_URL` локально не использовался.

## Требуется решение владельца

> **ЕДИНСТВЕННЫЙ НЕУТВЕРЖДЁННЫЙ ДЕНЕЖНЫЙ ПАРАМЕТР — БУДУЩАЯ РАЗОВАЯ ЦЕНА
> ПОДГОТОВКИ СОБСТВЕННОГО TTF. СЕЙЧАС ОНА ЯВНО РАВНА `0 KGS`.**

Если подготовка должна стать платной, нужно утвердить сумму и выпустить новую
immutable pricing version.
