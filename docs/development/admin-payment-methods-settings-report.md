# Отчёт — настройка способов оплаты через админку бота

- ТЗ: `admin-payment-methods-settings.md`.
- Дата: 15.11.2026, `Asia/Bishkek`.
- Ветка: `feat/admin-payment-methods-settings` (от `fix/order-urgency-step-stall`).
- Миграция: `20261116090000_admin_payment_methods_settings` (`REQUIRED_MIGRATION` в `health.controller.ts` обновлён).

## 1. Что сделано

### Модель данных (раздел 3, 8.2)

| Изменение | Где |
|---|---|
| `PaymentMethodConfig` (неизменяемые версии), `PaymentMethodConfigStatus` | `prisma/schema.prisma`, миграция |
| Частичный уникальный индекс «одна `ACTIVE` на метод» | миграция |
| CHECK: карта при `enabled` требует `card_number` (12–19 цифр), USDT требует `wallet_address` и `network = 'TRC20'`, поля чужого метода пустые | миграция |
| `ManualExchangeRate`, CHECK: курс 1–1000, `valid_until > valid_from`, отзыв заполняется парой полей | миграция |
| Частичный уникальный индекс TXID для `UNDER_REVIEW`/`CONFIRMED` | миграция |
| `User.paymentTermsVersion` / `paymentTermsAcceptedAt` | миграция |
| `OrderFileType.PAYMENT_SCREENSHOT`, новые `BotSessionState` для ввода и подтверждения | миграция |

### Сервисы (разделы 4, 5.1, 5.2, 8.3)

- `src/modules/payments/payment-details.validation.ts` — общие валидаторы: Luhn для карты, Base58Check `0x41` для TRC20, TXID, ручной курс, маски `•••• 1234` / `TXyZ…9aBc`. `env.validation.ts` использует их же, дублирующей логики больше нет.
- `PaymentMethodConfigService` (`src/modules/payments/settings/`):
  - `getActive`, `getAvailableMethods` (карта: включена, есть номер, настроены лимит и retention чеков; USDT: включён, есть кошелёк и действующий курс);
  - `update(admin, method, patch, expectedVersion)` — Serializable-транзакция: проверка версии, `SUPERSEDED` старой, создание новой, `AdminAuditEvent` `PAYMENT_METHOD_CONFIG_CHANGED` с масками, уведомление `BotNotification` каждому активному администратору. Одинаковые значения версию не создают. Конфликт → `ConflictException('PAYMENT_CONFIG_CHANGED')`;
  - `bootstrapFromEnvironment()` при старте: `INSERT … ON CONFLICT DO NOTHING`, audit `PAYMENT_METHOD_CONFIG_BOOTSTRAPPED`, актор — пользователь `TELEGRAM_ADMIN_ID` (upsert с ролью `ADMIN`, как в catalog release). Если в БД уже есть записи, env игнорируется, а в `logger.warn` пишется только метод, без значений;
  - `purgeExpiredInputSessions()` — очищает сессии с неподтверждёнными значениями через 10 минут.
- `ManualExchangeRateService` — `setRate`, `keepCurrent(expectedRateId)`, `revoke(expectedRateId)`, история, audit `EXCHANGE_RATE_SET` / `EXCHANGE_RATE_REVOKED` с предыдущим значением.
- `ManualExchangeRateAdapter` заменил `DisabledExchangeRateAdapter` (`source = 'ADMIN_MANUAL'`, `observedAt = createdAt`, `validUntil`). `USDT_SETTLEMENT_POLICY` = `MANUAL_USDT_SETTLEMENT_POLICY`. `assertFreshRate` проверяет `now < validUntil`, если источник его передаёт.
- `UsdtRateReminderService` — проверка раз в минуту. Начиная с 12:00 Бишкека в outbox (`BotNotification`) ставится напоминание с ключом `usdt-rate-reminder:<YYYY-MM-DD>`, только если USDT включён и кошелёк сохранён.
- `PaymentDetailsProvider` стал `async` и читает активную версию **внутри** транзакции `DRAFT → ISSUED` (`InvoicesService.issueInvoice`). Snapshot — `instructionVersion: 2` с `configId`/`configVersion`. `readPaymentDetailsSnapshot()` читает v1 и v2.
- `PaymentsService.submitUsdtPayment()` — TXID и скриншот обязательны (`APPROVED_USDT_EVIDENCE_POLICY`). Тип скриншота определяется по сигнатуре JPEG/PNG/WebP, лимит и retention те же, что у PDF. Дубликат TXID отклоняется (`TRANSACTION_ALREADY_SUBMITTED`) и сервисом, и индексом. Загрузка PDF и скриншотов использует общий `storeEvidence()`.

### Бот (разделы 5.3–5.5, 6, 8.4–8.7)

- Админ-меню: `⚙️ Способы оплаты` → `admin:paycfg` после `💳 Оплаты`. Все callbacks из таблиц 5.4 и 8.4, плюс служебные `admin:paycfg:retry`, `…:clear`, `…:rate:skip`. Самый длинный — `admin:paycfg:note:USDT_TRC20` (27 байт). Значения в callback_data не передаются, они лежат во `flowData`.
- Экраны: обзор (статусы, маски, версия, «Клиенты сейчас видят…» или предупреждение, что оплатить нельзя), карта, USDT с блоком курса, история (10 версий, изменённые поля в маске), история курсов (14).
- Ввод: проверка с причиной ошибки и сохранением состояния. Сообщение с номером карты или адресом удаляется (`BotResponse.deleteSourceMessage`, в транспорте best-effort `deleteMessage`). Экран подтверждения: «Было/Станет», превью для клиента, число выставленных счетов; адрес TRC20 показан полностью, начало и конец выделены. «Адрес/номер не изменился» → версия не создаётся.
- Вкл/выкл: включить без реквизитов нельзя («Сначала укажите номер карты»); перед выключением — подтверждение и предупреждение, если способ последний.
- Курс: ввод → комментарий/«Пропустить» → подтверждение (предыдущий курс, изменение в %, пример на 1 000 KGS, предупреждение при изменении больше 5%). `✅ Оставить` всегда берёт действующий **сейчас** курс по `rateId` из БД; кнопка вчерашнего уведомления открывает экран подтверждения, а не применяет старое значение.
- Доступ: `TelegramAdminGuard` на всех `admin:paycfg*` и в состояниях ввода; только личный чат («Доступно только в личном чате»); ожидание ввода 10 минут (`flowData.expiresAt`), позднее сообщение не трактуется как номер; `🏠 Главное меню`, отмена и подтверждение очищают `flowData`. Toggle и `clear` добавлены в mutation-callbacks, поэтому со старого экрана они не выполняются.
- Клиент: кнопки методов строятся из `getAvailableMethods()` при каждом показе, без кэша, так что изменения видны сразу во всех инстансах. Фраза «Бот покажет только метод…» удалена. Устаревшая кнопка метода перерисовывает `💳 Оплата заказа` со строкой «Этот способ оплаты сейчас недоступен» и toast'ом. Уже выставленный счёт открывается по своему snapshot, даже если метод выключили.
- Правила (8.7): тексты в `BOT_MESSAGES` (`PAYMENT_TERMS`, `PAYMENT_EXACT_AMOUNT_*`, `PAYMENT_NO_REFUND`, `PAYMENT_AMOUNT_MISMATCH`), версия `PAYMENT_TERMS_VERSION = 1`. Однократное согласие `✅ Понятно, согласен` показывается **до выставления** счёта, чтобы не тратить 10-минутное окно. На экране реквизитов есть предупреждение о точной сумме и кнопка `✅ Я оплатил` (без согласия кнопки нет, доказательства не принимаются). В «Помощь» и на экран оплаты добавлена кнопка `📜 Правила оплаты`.
- Доказательства: карта — `✅ Я оплатил` → PDF. USDT — `✅ Я оплатил` → TXID (неверный → повтор с причиной, дубликат → «Эта транзакция уже отправлена на проверку») → скриншот (фото Telegram или файл-изображение). Добавлен разбор `message.photo`.
- `AMOUNT_MISMATCH`: клиент получает текст правил и кнопку `💳 Новый счёт` (`event:reinvoice:<orderId>` → `createReplacementDraft` → выбор способа).
- `admin:pay:view:*`: строка «Реквизиты счёта: версия N (сейчас действует версия M)», для USDT — ожидаемые USDT и KGS, курс счёта, кошелёк из snapshot, TXID со ссылкой на Tronscan, кнопка `🖼 Открыть скриншот` (отправляется отдельным сообщением через `sendPhoto`).
- Уведомления: `🔐 Изменены реквизиты: <метод>, версия N, <время>` всем администраторам; ежедневное `💱 Курс USDT на сегодня` с кнопками `💱 Ввести новый курс` / `✅ Оставить <курс>` (вторая — только при действующем курсе).
- Логи: в redaction добавлены `card_number`, `wallet_address`, `paymentDetailsSnapshot.walletAddress`, `patch.*`, `flowData.patch.*`; `logger-redaction.spec.ts` расширен.

### Документация

`docs/business/payments.md`, `docs/business/approved-payment-rules.md` (решения владельца от 15.11.2026), `docs/operations/payments.md` («Как сменить реквизиты», подозрение на подмену, откат), `docs/deployment/owner-env-checklist.md` и `.env.example` (env только для bootstrap), `docs/architecture/prisma-schema.md`.

## 2. Тесты

| Файл | Что покрыто |
|---|---|
| `payment-details.validation.spec.ts` | карта (пробелы/дефисы, Luhn, длина), TRC20 (checksum, не-TRON адреса), общая env-валидация, TXID, курс `89,5`/`89.5`, отказ `0`, `-1`, `8950`, лишние знаки |
| `settings/bishkek-time.spec.ts` | «до 14:00 следующего дня» для ввода днём, до и после полуночи; момент 12:00 |
| `exchange-rate.port.spec.ts` | свежесть по `validUntil`; округление вверх: 1 000 KGS = 11.173185, 1 500 KGS = 16.759777 USDT при 89.5 |
| `receipt-validator.service.spec.ts` | сигнатуры JPEG/PNG/WebP; `.png` с PDF внутри отклоняется |
| `bot.service.payment-config.spec.ts` (15) | ввод → подтверждение → сохранение с удалением сообщения; неверный номер с причиной; подмена TRC20, «Адрес не изменился»; не-администратор; только личный чат; истёкшее ожидание; выключение последнего метода; включение без реквизитов; обзор; динамические кнопки клиента; устаревшая кнопка метода; согласие → `✅ Я оплатил` и предупреждение о сумме; старый счёт показывает старую карту; неверный и повторный TXID; без скриншота попытка не создаётся |
| `telegram.transport.payment-notifications.spec.ts` | `AMOUNT_MISMATCH` → правила и `💳 Новый счёт`; напоминание о курсе с `✅ Оставить 89.50` |
| `test/payment-settings.integration-spec.ts` (PostgreSQL, 11) | версии/`SUPERSEDED`/audit без полных номеров; одинаковое значение и конфликт версии; два параллельных `update` → одна `ACTIVE`, второй получает `ConflictException`; частичный индекс; CHECK; bootstrap параллельно дважды → v1 один раз, потом env игнорируется; `getAvailableMethods` (без курса, без retention, истёкший, отозванный, выключенный); выбор курса, `Оставить`, старый `rateId`; ровно одно напоминание в день при параллельных запусках, отправка после 12:00, нет при выключенном USDT; очистка сессий через 10 минут |

Результаты (локально, Node 24, PostgreSQL 16 в docker, `handwrite_test`):

| Команда | Результат |
|---|---|
| `npm run lint` | 0 problems |
| `npm test` | 58 suites, 280 tests — passed |
| `npm run test:integration` | 10 suites, 28 tests — passed |
| `npm run test:e2e` | 3 suites, 14 tests — passed |
| `npm run build` | passed |
| `prisma migrate deploy` | миграция применена к `handwrite_test` |

## 3. Решения и отклонения, о которых нужно знать

1. **Действующий курс.** Берётся последняя по `createdAt` запись. Если она отозвана или вне окна, курса нет: более старая неотозванная запись **не** восстанавливается. Так `⛔ Отозвать курс` гарантированно скрывает USDT, как требует 8.2. Буквальное прочтение «последняя среди неотозванных» вернуло бы предыдущий курс.
2. **Согласие с правилами** запрашивается до выставления счёта, а не на экране реквизитов. Иначе клиент тратил бы 10-минутное окно на чтение правил.
3. **Скриншот** хранится в существующем `PaymentAttempt.receiptFileId` как `OrderFile` типа `PAYMENT_SCREENSHOT`. Отдельной колонки нет.
4. **Полный адрес кошелька** показывается и на экране проверки платежа администратором: так требует 8.6 для сверки на Tronscan. Карта там в маске.
5. **Кэша нет**: `getAvailableMethods()` читает БД на каждом показе (это 2–3 запроса).
6. «Уже выставленные счета (N)» — это все `ISSUED`-счета метода. До запуска job истечения сюда могут попадать уже просроченные.
7. Bootstrap и напоминание не запускаются при `NODE_ENV=test` (как у других воркеров), в тестах их вызывают явно.
8. В `prisma migrate diff` есть несвязанный с задачей дрейф схемы (rename FK, индекс `invoices_quote_id_idx` и т. п.). В миграцию он не включён.

## 4. Что не проверено

- Реальная доставка в Telegram (`deleteMessage`, `sendPhoto`, HTML-ссылка Tronscan) и деплой на Railway не проверялись: доступа к боту и Railway нет. Миграцию нужно применить через `npm run db:deploy`. После первого старта проверьте в логах `PAYMENT_METHOD_CONFIG_*`, а в `⚙️ Способы оплаты` — что реквизиты перенесены в v1.
- Полный сквозной путь «смена карты в админке → новый счёт на PostgreSQL содержит новую карту» автоматическим тестом не покрыт. Покрыты отдельно: чтение активной версии в провайдере внутри транзакции выставления, версии на БД и отображение snapshot в боте.
- Интеграционный тест очищает `payment_method_configs` и `manual_exchange_rates` в тестовой БД. На production его запускать нельзя (setup это и так запрещает).
