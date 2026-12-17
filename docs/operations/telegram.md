# Администрирование Telegram-бота

Этот runbook описывает эксплуатацию Telegram-бота HandWrite в production: настройку Railway, регистрацию webhook, выдачу административного доступа, ежедневные операции, диагностику и аварийное отключение.

> Production readiness проекта имеет статус `NO-GO` до завершения внешних и owner acceptance-проверок. Сам Telegram transport можно проверять, но команды compiler, production, archive и plotter нельзя использовать для реального производства до приёмки соответствующих контуров.

## Модель доступа

- Клиент идентифицируется по Telegram user ID. При первом сообщении пользователь создаётся или обновляется в базе.
- Единственный первоначальный администратор задаётся через `TELEGRAM_ADMIN_ID`.
- При `/start` пользователь с этим Telegram ID получает роль `ADMIN` в базе и пункт меню `Администрирование`.
- Каждая административная команда повторно проверяет и Telegram ID, и роль `ADMIN`, и отсутствие блокировки пользователя.
- Нельзя выдавать административный доступ изменением payload, callback или HTTP-запроса. Не редактируйте роль напрямую в production-базе в обход штатной проверки.

Если администратор сменился, сначала замените `TELEGRAM_ADMIN_ID` в Railway, выполните redeploy и отправьте новому аккаунту `/start`. Доступ старого аккаунта по-прежнему должен быть отдельно проверен и отозван в базе уполномоченным способом до передачи эксплуатации.

## Production ENV в Railway

Переменные задаются в сервисе backend, а не только в сервисах PostgreSQL или Bucket.

| Переменная                | Значение                                               |
| ------------------------- | ------------------------------------------------------ |
| `TELEGRAM_ENABLED`        | `true`                                                 |
| `TELEGRAM_BOT_TOKEN`      | token, выданный BotFather                              |
| `TELEGRAM_ADMIN_ID`       | положительный числовой Telegram user ID администратора |
| `TELEGRAM_TRANSPORT`      | `webhook`                                              |
| `TELEGRAM_WEBHOOK_URL`    | `https://<public-domain>/telegram/webhook`             |
| `TELEGRAM_WEBHOOK_SECRET` | случайная URL-safe строка длиной 32–256 символов       |

Требования безопасности:

- token и webhook secret хранить только как Railway secrets;
- не отправлять их в чат, issue, CI-логи или скриншоты;
- не записывать реальные значения в `.env.example` и Git;
- `TELEGRAM_WEBHOOK_SECRET` генерирует владелец инфраструктуры; backend только валидирует его;
- в production разрешён только transport `webhook`; polling предназначен для локальной разработки;
- один token нельзя одновременно использовать в production webhook и локальном polling.

До приёмки соответствующих подсистем оставьте выключенными:

```dotenv
COMPILER_WORKER_ENABLED=false
PRODUCTION_WORKER_ENABLED=false
ARCHIVE_WORKER_ENABLED=false
PLOTTER_GATEWAY_ENABLED=false
```

Полный список переменных находится в [environment.md](../development/environment.md), owner checklist — в [owner-env-checklist.md](../deployment/owner-env-checklist.md).

## Первый запуск

### 1. Проверить backend

После deploy оба запроса должны вернуть HTTP `200`:

```powershell
Invoke-RestMethod 'https://<public-domain>/health/live'
Invoke-RestMethod 'https://<public-domain>/health/ready'
```

- `/health/live` подтверждает, что процесс работает;
- `/health/ready` проверяет PostgreSQL, обязательную migration и object storage.

Не заменяйте Railway healthcheck `/health/ready` на `/health/live`: живой процесс с недоступной базой или storage не готов принимать работу.

### 2. Зарегистрировать webhook

При `TELEGRAM_TRANSPORT=webhook` приложение само вызывает `setWebhook` при каждом старте. В логах должно появиться `Telegram webhook registered`.

Если вместо этого записан `TELEGRAM_WEBHOOK_REGISTRATION_FAILED`, проверьте token и URL и перезапустите сервис либо зарегистрируйте webhook вручную: запустите локально в PowerShell. Ввод через secure prompt не оставляет token и secret в истории команд:

```powershell
$secureToken = Read-Host 'Telegram bot token' -AsSecureString
$secureWebhook = Read-Host 'Webhook secret from Railway' -AsSecureString
$botToken = [Net.NetworkCredential]::new('', $secureToken).Password
$webhookSecret = [Net.NetworkCredential]::new('', $secureWebhook).Password

$body = @{
    url = 'https://<public-domain>/telegram/webhook'
    secret_token = $webhookSecret
    allowed_updates = @('message', 'callback_query')
    drop_pending_updates = $false
} | ConvertTo-Json

Invoke-RestMethod `
    -Method Post `
    -Uri "https://api.telegram.org/bot$botToken/setWebhook" `
    -ContentType 'application/json' `
    -Body $body

Invoke-RestMethod "https://api.telegram.org/bot$botToken/getWebhookInfo" |
    ConvertTo-Json -Depth 5

Remove-Variable secureToken, secureWebhook, botToken, webhookSecret, body
```

Не выполняйте эту операцию в Railway Console: runtime-образ может не содержать `curl` или `node`, а ввод секрета в строке команды попадёт в shell history.

### 3. Проверить результат

В ответе `getWebhookInfo` проверьте:

- `url` точно совпадает с `TELEGRAM_WEBHOOK_URL`;
- `allowed_updates` содержит `message` и `callback_query`;
- `pending_update_count` уменьшается и в штатном режиме близок к нулю;
- отсутствуют `last_error_message` и повторяющиеся ошибки доставки.

Затем выполните smoke-проверку:

1. Администратор отправляет `/start` и видит кнопку `Администрирование`.
2. Обычный пользователь отправляет `/start` и не видит административную кнопку.
3. Обычный пользователь не может выполнить административную команду.
4. `/help` открывает справку, `/cancel` отменяет текущий сценарий.
5. В Railway logs нет циклических рестартов и ошибок обработки webhook.

## Интерфейс пользователя

Основное меню клиента:

- `Рассчитать и оформить заказ`;
- `Тарифы и цены`;
- `Мои заказы`;
- `Мои шрифты`;
- `Возможности`;
- `Как всё работает`.

Меню и мастера работают как один заменяемый экран: callback редактирует текущее сообщение, а после текстового ввода предыдущий экран удаляется или лишается клавиатуры. Подтверждения оплаты, публикации прайса, производства и выдачи остаются отдельными событиями и автоматически не удаляются.

Клиентский список тарифов показывает только активные версии, включённые в опубликованный прайс и действующие на текущую дату. Если опубликованного тарифа нет, бот не показывает цену из каталога как доступную клиенту.

Список шрифтов всегда начинается с системных профилей `Inter`, затем `Montserrat`. После них бот показывает готовые custom-профили владельца и его pending-профили, для которых уже получен PDF. Pending-профиль можно оценить и оплатить по общему `CUSTOM_DEFAULT`, но заказ сохраняет production hold до активации проверенного asset. Публикация прайса блокируется, если системный профиль, его asset или явный коэффициент отсутствует.

В разделе `Мои шрифты` клиент создаёт `CUSTOM`-профиль, скачивает versioned PDF с reference code, печатает и заполняет его одной ручкой. Бот принимает только PDF до 20 МБ/20 страниц, проверяет расширение, MIME, `%PDF-`, parser и ownership, сохраняет private immutable source version и уведомляет администратора. Клиент никогда не загружает JSON, TTF или stroke geometry.

Администратор скачивает PDF из карточки профиля, локально готовит TTF и загружает его в one-time admin context. Backend проверяет `.ttf`, MIME/signature, bounded table directory, обязательные tables и Unicode coverage; каждый upload создаёт новую source version. TTF переводит профиль только в `AWAITING_OPERATOR_REVIEW`. Готовность наступает после закрытого импорта проверенного внутреннего stroke asset; это действие фиксирует audit, снимает holds идемпотентно и уведомляет клиента.

Поддержка работает внутри бота: нажатие кнопки устанавливает `AWAITING_SUPPORT_MESSAGE`, следующий текст создаёт `SupportTicket` и первое `SupportMessage`, а durable `BotNotification` сообщает администратору. Ответ администратора сохраняется до доставки и переводит ticket в `WAITING_FOR_USER`. Пользователь видит только свои обращения; закрытый ticket не принимает сообщения. Полный текст поддержки не логируется.

Общие опубликованные правила `CUSTOM_DEFAULT` задают коэффициент и одноразовую стоимость подготовки для новых пользовательских шрифтов. До их публикации готовый custom-профиль остаётся в карточке владельца, но не предлагается в заказе.

Административная кнопка `🩺 Проверить готовность каталога` использует тот же read-only readiness service, что и блокировка нового заказа. Открытые проблемы имеют устойчивый fingerprint в БД; одинаковая проблема не создаёт уведомление чаще одного раза в сутки. Исправление закрывает issue и создаёт одно уведомление `✅`.

Публичные команды:

| Команда   | Назначение                                                   |
| --------- | ------------------------------------------------------------ |
| `/start`  | регистрация/обновление пользователя и открытие главного меню |
| `/help`   | справка по текущим возможностям                              |
| `/cancel` | отмена активного многошагового сценария                      |

Предложение выдачи, отказ и подтверждение получения выполняются кнопками в карточке уведомления. Старые команды сохранены только для обратной совместимости.

## Административные команды

Основной административный интерфейс — кнопочное меню. Создание версии тарифа, активация, добавление immutable-цены в pricing draft, preview и публикация выполняются без ручного переноса ID и checksum.

Карточка тарифа отдельно показывает `Tariff.id` и `TariffVersion.id`. Активация всегда передаёт `Tariff.id`, добавление версии в прайс — `TariffVersion.id`. Оба значения можно скопировать кнопкой; если Telegram-клиент не поддерживает `copy_text`, ID остаётся доступен в блоке `<code>`.

Перед публикацией бот валидирует draft и сохраняет checksum подтверждения в серверной сессии на 10 минут. Изменившийся после preview draft не публикуется. Quote validity и rounding policy являются явными бизнес-решениями администратора: бот не подставляет неутверждённые значения.

Из карточки тарифа можно запустить частичное изменение: текущие название, описание, цена и включённые чертежи подставляются из последней версии, каждое поле можно оставить без изменений. Бизнес-изменение создаёт новую версию и показывает diff. Отдельная смена даты доступна только для последней будущей версии, которая ещё не опубликована, не добавлена в pricing configuration и не использована заказом или расчётом; граница предыдущей версии меняется в той же транзакции.

Разделы `Каталог → Инструменты/Носители/Профили почерка` содержат списки, карточки, создание, смену статуса и копирование ID. В pricing draft кнопками настраиваются доплаты за чертежи, инструмент и категорию содержимого, носитель, коэффициент почерка и подготовку индивидуального почерка. Значение `0` является явным бесплатным правилом. Клиенту показываются только активные опции, для которых есть подходящее правило в опубликованном прайсе.

Команды ниже сохранены для аварийного доступа и обратной совместимости. Они защищены теми же проверками роли и audit trail, но не являются штатным интерфейсом. Значения `<...>` заменяются реальными параметрами без угловых скобок.

### Тарифы и каталог

```text
/pricing_draft
/pricing_set_tariff <draftId> <tariffVersionId> <KGS>
/pricing_set_validity <draftId> <minutes>
/pricing_set_rounding <draftId> <HALF_UP|UP> <0|2>
/pricing_preview <draftId>
/pricing_publish <draftId> <checksum>

/catalog_tariff_create <BASIC|MEDICAL|DRAFTING> <KGS> <ISO-date> <name_with_underscores>
/catalog_tariff_active <id> <on|off>
/catalog_tool_create <code> <PEN|PENCIL> <color> <name_with_underscores>
/catalog_tool_active <id> <on|off>
/catalog_media_create <code> <true|false> <name_with_underscores>
/catalog_media_active <id> <on|off>
/catalog_handwriting_create <name_with_underscores>
/catalog_handwriting_status <id> <DRAFT|ACTIVE|INACTIVE>
```

Публикуйте pricing draft только после проверки preview и checksum. Тарифы и правила платежей нельзя считать production-approved до owner acceptance.

### Компиляция

```text
/compiler_install_asset <handwritingProfileId>
/compile <orderId>
/compilation_status <compilationId>
/compilation_preview <compilationId> <pageNumber>
```

Не включайте `COMPILER_WORKER_ENABLED` и не запускайте production-компиляции до проверки LibreOffice, шрифтов, лимитов документов и визуальной приёмки результатов.

### Производство

```text
/production_queue
/production_generate <jobId> <compilationId> <profileId>
/production_rank <jobId> <version> <rank|clear> <reason>
/production_start <jobId> CONFIRM
/production_operation_start <operationId>
/production_operation_complete <operationId>
/production_operation_fail <operationId> <PAPER_DAMAGED|TOOL_FAILURE|PLOTTER_ALARM_REPORTED_MANUALLY|OTHER> <note>
/production_finish <runId> CONFIRM
/production_abort <runId> CONFIRM <reason>
/production_download <artifactId>
/production_reprint <sourceJobId> <page|full> <pageNumber|0> CONFIRM <reason>
```

Перед `/production_start` оператор обязан физически проверить профиль, фиксацию листа, зажимы, origin/homing, инструмент, pen-up, preview, checksum и аварийную остановку. `CONFIRM` — осознанное подтверждение физической операции, а не формальность.

Не включайте `PRODUCTION_WORKER_ENABLED` и `PLOTTER_GATEWAY_ENABLED` до hardware acceptance. При любой неопределённости используйте abort и ручную процедуру из документации производственного контура.

### Архив

```text
/archive_list
/archive_download <archiveId>
/archive_confirm <downloadId> CONFIRM
/archive_regenerate <orderId> CONFIRM <reason>
```

После download бот показывает размер и SHA-256. Сначала проверьте сохранённый архив, только затем выполняйте `/archive_confirm`: подтверждение запускает необратимый 48-часовой таймер удаления по действующей политике хранения.

Не включайте `ARCHIVE_WORKER_ENABLED` до проверки backup/restore и retention policy.

### Выдача заказа

```text
/delivery_list
/delivery_propose <deliveryId> <version> <startsISO> <endsISO> <expiresISO|default> <location>
/delivery_handover <deliveryId> <version> CONFIRM
/notebook_intake <deliveryId> <version> CONFIRM <description>
```

Используйте ISO-даты с часовым поясом, например `2026-11-12T15:00:00+06:00`. Перед handover проверьте заказ и получателя; повторная команда с устаревшей `version` должна быть отклонена.

## Ежедневное администрирование

В начале смены:

1. Проверить `/health/ready`.
2. Проверить `getWebhookInfo`: URL, pending updates и последнюю ошибку.
3. Просмотреть Railway logs на рестарты, ошибки Telegram и недоступность зависимостей.
4. Убедиться, что незавершённые production/delivery операции соответствуют журналу смены.
5. Не включать feature flags, не прошедшие acceptance.

В конце смены:

1. Завершить или явно abort незавершённые физические операции.
2. Зафиксировать ID проблемных заказов, job/run и безопасный `requestId`, но не персональные данные.
3. Проверить очередь уведомлений и `pending_update_count`.
4. Эскалировать расхождения по [incident-response.md](incident-response.md).

## Диагностика

### Бот не отвечает

Проверяйте по порядку:

1. `/health/live` и `/health/ready` возвращают `200`.
2. Railway deployment имеет статус healthy и не перезапускается.
3. В backend-сервисе заданы все шесть `TELEGRAM_*` переменных.
4. `getWebhookInfo.url` совпадает с production URL.
5. `last_error_message` не указывает на HTTP `401`, `404`, timeout или `5xx`.
6. `TELEGRAM_ENABLED=true`, а `TELEGRAM_TRANSPORT=webhook`.
7. После изменения ENV выполнен redeploy.

### HTTP-коды webhook

| Код           | Значение                                                                 | Действие                                                                                           |
| ------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `200`         | update принят или безопасно распознан как повторный                      | дополнительных действий не требуется                                                               |
| `401`         | отсутствует или не совпадает webhook secret                              | сравнить Railway secret и `secret_token` последнего `setWebhook`, затем перерегистрировать webhook |
| `404`         | Telegram transport выключен, secret не настроен или указан неверный путь | проверить ENV, deploy и URL `/telegram/webhook`                                                    |
| `429`         | превышен лимит webhook                                                   | остановить источник спама, проверить Telegram URL и масштаб инцидента                              |
| `5xx`/timeout | ошибка приложения или зависимости                                        | проверить readiness и структурированные logs по `requestId`                                        |

Webhook ограничен 600 запросами в минуту на instance, пользователь — 10 updates за 10 секунд. Лимиты хранятся в памяти процесса и не являются распределённой защитой. До появления общей rate-limit инфраструктуры production должен работать в одном Railway replica либо иметь эквивалентный лимит на внешнем proxy.

Обработанные Telegram update сохраняются в базе. Повторная доставка не должна повторно выполнять бизнес-операцию; processing lease составляет 5 минут, максимальное число попыток — 5.

### Нет кнопки `Администрирование`

1. Убедиться, что `TELEGRAM_ADMIN_ID` — именно user ID аккаунта, а не chat ID, username или ID бота.
2. Проверить значение в backend-сервисе Railway и redeploy.
3. Отправить боту `/start`, чтобы синхронизировать пользователя и роль.
4. Убедиться, что пользователь не заблокирован.
5. Проверить безопасные server logs. Не обходить guard ручным вызовом endpoint.

### Webhook показывает старую ошибку

`last_error_message` хранит последнюю ошибку Telegram и может не исчезнуть мгновенно. После исправления отправьте `/start`, убедитесь, что новый update обработан, `pending_update_count` уменьшается, а время последней ошибки не обновляется.

## Аварийное отключение

Если бот выполняет некорректные действия или утёк webhook secret:

1. Установить `TELEGRAM_ENABLED=false` в backend-сервисе Railway и выполнить redeploy.
2. Удалить webhook, сохранив ожидающие updates для последующего расследования:

```powershell
$secureToken = Read-Host 'Telegram bot token' -AsSecureString
$botToken = [Net.NetworkCredential]::new('', $secureToken).Password
$body = @{ drop_pending_updates = $false } | ConvertTo-Json

Invoke-RestMethod `
    -Method Post `
    -Uri "https://api.telegram.org/bot$botToken/deleteWebhook" `
    -ContentType 'application/json' `
    -Body $body

Remove-Variable secureToken, botToken, body
```

3. Сохранить безопасные логи, deployment ID, время инцидента и затронутые публичные ID.
4. Следовать [incident-response.md](incident-response.md).

Для восстановления исправьте причину, выполните deploy, дождитесь успешного `/health/ready` и записи `Telegram webhook registered` в логах и проведите smoke-проверку. Не используйте `drop_pending_updates=true` без отдельного решения владельца: это удаляет необработанные сообщения на стороне Telegram.

## Ротация секретов

### Webhook secret

1. Сгенерировать новый secret длиной 32–256 символов из `A-Z`, `a-z`, `0-9`, `_`, `-`.
2. Обновить `TELEGRAM_WEBHOOK_SECRET` в Railway и выполнить redeploy.
3. Убедиться, что в логах есть `Telegram webhook registered`: приложение регистрирует новый secret при старте.
4. Проверить `/start`, административный guard и `getWebhookInfo`.
5. Удалить старое значение из утверждённого secret manager, если оно хранилось отдельно.

Во время redeploy возможна короткая пауза доставки с `401`; проводите ротацию в maintenance window.

### Bot token

Ротация token требует maintenance window:

1. Отключить Telegram transport.
2. Перевыпустить token через BotFather.
3. Обновить `TELEGRAM_BOT_TOKEN` в Railway и redeploy.
4. Зарегистрировать webhook уже с новым token.
5. Выполнить полный smoke-test и убедиться, что старый token больше не работает.

Общая политика ротации описана в [secret-rotation.md](../security/secret-rotation.md).

## Что нельзя логировать

Запрещено помещать в логи и обращения поддержки:

- bot token и webhook secret;
- полные Telegram update payload;
- содержимое документов и архивов;
- чеки, номера карт и другие платёжные данные;
- адреса, location и персональные сообщения клиентов;
- signed download URLs и внутренние storage credentials.

Для диагностики используйте время, безопасный `requestId`, Telegram `update_id`, публичные ID сущностей и нормализованный error code.

## Известные ограничения интерфейса

- Списки тарифов, инструментов, носителей и профилей почерка показываются страницами по 8 сущностей.
- `Inter` 4.1 и `Montserrat` 7.222 создаются bootstrap и получают разные versioned SFF JSON, офлайн сконвертированные из официальных Regular TTF. Runtime проверяет schema, полный glyph set и canonical checksum; prototype fallback запрещён.
- Системные assets ведут ручку по упрощённым контурам outline glyphs и поэтому могут давать двойной контур. Они не являются centerline-шрифтами; визуальная проверка preview и аппаратная owner acceptance остаются обязательными.
- Разделы компиляции, производства, архивов и выдачи используют существующие списки и проверки доменных сервисов; safety-critical операции по-прежнему требуют отдельного подтверждения.
- `copy_text` поддерживается Telegram Bot API, но отсутствует в типах `telegraf@4.16.3`; в проекте используется узкий локальный тип кнопки и единая проверенная точка сериализации в transport.
- Ручная приёмка должна выполняться двумя пользователями и одним администратором на актуальных Telegram Desktop и мобильном клиенте после применения migrations `20261112180000_bot_checkout_flow`, `20261112210000_system_handwriting_profiles`, `20261112230000_custom_handwriting_and_catalog_readiness` и `20261113120000_support_font_fulfillment`.
