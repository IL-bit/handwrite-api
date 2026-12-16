export const BOT_CALLBACKS = {
  SERVICES: 'menu:services',
  PRICING: 'menu:pricing',
  NEW_ORDER: 'menu:new_order',
  MY_ORDERS: 'menu:orders',
  MY_HANDWRITINGS: 'menu:handwritings',
  HELP: 'menu:help',
  FAQ: 'menu:faq',
  SUPPORT: 'menu:support',
  MY_SUPPORT: 'support:list',
  SUPPORT_CANCEL: 'support:cancel',
  SUPPORT_SELECT_ORDER: 'support:select-order',
  HOME: 'menu:home',
  ADMIN_OPEN: 'admin:open',
  ADMIN_PAYMENTS: 'admin:payments',
  ADMIN_BACK: 'admin:back',
  ADMIN_PRICING: 'admin:pricing',
  ADMIN_CATALOG: 'admin:catalog',
  ADMIN_ORDERS: 'admin:orders',
  ADMIN_COMPILER: 'admin:compiler',
  ADMIN_PRODUCTION: 'admin:production',
  ADMIN_PLOTTER: 'admin:plotter',
  ADMIN_ARCHIVE: 'admin:archive',
  ADMIN_DELIVERY: 'admin:delivery',
  ADMIN_SUPPORT: 'admin:support',
  ADMIN_SYSTEM: 'admin:system',
  ADMIN_PURGE_OWN_ORDERS: 'admin:purge-own',
  ADMIN_PURGE_OWN_ORDERS_CONFIRM: 'admin:purge-own:confirm',
  ADMIN_TARIFFS: 'admin:tariffs',
  ADMIN_TARIFF_CREATE: 'admin:tariff:new',
  ADMIN_CATALOG_READINESS: 'admin:catalog:readiness',
  ADMIN_CATALOG_RELEASE_PREVIEW: 'admin:catalog:release:preview',
  ADMIN_CATALOG_RELEASE_CONFIRM: 'admin:catalog:release:confirm',
  ADMIN_CATALOG_RELEASE_CANCEL: 'admin:catalog:release:cancel',
  ADMIN_CATALOG_RELEASE_DIAGNOSTICS: 'admin:catalog:release:diag',
  ADMIN_PRICING_DRAFT: 'admin:pricing:draft',
  ADMIN_PRICING_TARIFFS: 'admin:pricing:tariffs',
  ADMIN_PRICING_VALIDITY: 'admin:pricing:validity',
  ADMIN_PRICING_PREVIEW: 'admin:pricing:preview',
  ADMIN_PRICING_PUBLISH: 'admin:pricing:publish',
  ORDER_URGENCY_STANDARD: 'order:urgency:standard',
  ORDER_URGENCY_EXPRESS: 'order:urgency:express',
  ORDER_MEDIA_SHEETS: 'order:media:sheets',
  ORDER_MEDIA_NOTEBOOK: 'order:media:notebook',
  ORDER_QUOTE_CONFIRM: 'order:quote:confirm',
  ORDER_PAYMENT_BANK: 'order:payment:bank',
  ORDER_PAYMENT_USDT: 'order:payment:usdt',
  ORDER_STATUS: 'order:status',
  ORDER_CALCULATE: 'order:calculate',
  ORDER_CHANGE_TARIFF: 'order:change:tariff',
  ORDER_CHANGE_HANDWRITING: 'order:change:handwriting',
  ORDER_CHANGE_TOOLS: 'order:change:tools',
  ORDER_A3_ACCEPT: 'order:a3:accept',
  ORDER_REPLACE_DOCUMENT: 'order:document:replace',
  // «event:» — works from any screen and from notifications
  WORD_GUIDE: 'event:wordguide',
  ORDER_CANCEL_CONFIRM: 'order:cancel:confirm',
  ORDER_CANCEL_KEEP: 'order:cancel:keep',
  ORDER_CANCEL: 'order:cancel',
  ORDER_BACK_DEADLINE: 'order:back:deadline',
  ORDER_BACK_URGENCY: 'order:back:urgency',
  ORDER_BACK_MEDIA: 'order:back:media',
  HANDWRITING_CREATE: 'handwriting:create',
  HANDWRITING_TEMPLATE: 'handwriting:template',
  HANDWRITING_TEMPLATE_PRINT: 'handwriting:template:print',
  HANDWRITING_TEMPLATE_CURSIVE: 'handwriting:template:cursive',
  HANDWRITING_UPLOAD: 'handwriting:upload',
  PAYMENT_RULES: 'menu:payment_rules',
  ORDER_PAYMENT_DONE: 'order:payment:done',
  ORDER_PAYMENT_TERMS_ACCEPT: 'order:payment:terms',
  // Payment settings (TelegramAdminGuard, private chat only). Values such as
  // card numbers or wallets never travel in callback_data: they wait for
  // confirmation in BotSession.flowData.
  ADMIN_PAYCFG: 'admin:paycfg',
  ADMIN_PAYCFG_CARD: 'admin:paycfg:card',
  ADMIN_PAYCFG_CARD_NUMBER: 'admin:paycfg:card:number',
  ADMIN_PAYCFG_CARD_RECIPIENT: 'admin:paycfg:card:recipient',
  ADMIN_PAYCFG_CARD_BANK: 'admin:paycfg:card:bank',
  ADMIN_PAYCFG_CARD_TOGGLE: 'admin:paycfg:card:toggle',
  ADMIN_PAYCFG_USDT: 'admin:paycfg:usdt',
  ADMIN_PAYCFG_USDT_WALLET: 'admin:paycfg:usdt:wallet',
  ADMIN_PAYCFG_USDT_TOGGLE: 'admin:paycfg:usdt:toggle',
  ADMIN_PAYCFG_NOTE_CARD: 'admin:paycfg:note:BANK_CARD',
  ADMIN_PAYCFG_NOTE_USDT: 'admin:paycfg:note:USDT_TRC20',
  ADMIN_PAYCFG_CONFIRM: 'admin:paycfg:confirm',
  ADMIN_PAYCFG_CANCEL: 'admin:paycfg:cancel',
  ADMIN_PAYCFG_RETRY: 'admin:paycfg:retry',
  ADMIN_PAYCFG_CLEAR: 'admin:paycfg:clear',
  ADMIN_PAYCFG_HISTORY: 'admin:paycfg:history',
  ADMIN_PAYCFG_RATE: 'admin:paycfg:rate',
  ADMIN_PAYCFG_RATE_SKIP_NOTE: 'admin:paycfg:rate:skip',
  ADMIN_PAYCFG_RATE_KEEP: 'admin:paycfg:rate:keep',
  ADMIN_PAYCFG_RATE_REVOKE: 'admin:paycfg:rate:revoke',
  ADMIN_PAYCFG_RATE_HISTORY: 'admin:paycfg:rate:history',
} as const;

/**
 * Version of the client payment and refund terms below. Increase it whenever
 * PAYMENT_TERMS / PAYMENT_EXACT_AMOUNT_* / PAYMENT_NO_REFUND change: every
 * client is asked to agree again before the next payment.
 */
export const PAYMENT_TERMS_VERSION = 1;

export const BOT_MESSAGES = {
  START:
    '<b>👋 Привет! Это HandWrite KGZ</b>\n\nМы сделали сервис, чтобы избавить тебя от:\n\n🔸 ночей за переписыванием лекций\n🔸 боли в руке к концу тетради\n🔸 помарок и исправлений на чистовике\n\nТы загружаешь DOCX — плоттер пишет его настоящей синей ручкой на листах A4/A5 или в тетради. Можно даже твоим почерком.\n\n📚 Конспекты и лекции\n✏️ Зарисовки и схемы\n📐 Чертежи и обозначения\n\n💳 От 15 сом за страницу, точная цена видна до оплаты.\n\nЖми «📝 Оформить заказ» 👇',
  HELP: '<b>📖 Как это работает</b>\n\n1. Выбираешь тариф и носитель.\n2. Загружаешь один DOCX.\n3. Подтверждаешь анализ и выбираешь шрифт с инструментами.\n4. Указываешь желаемый срок и класс обработки.\n5. Получаешь подробный расчёт.\n6. Подтверждаешь заказ и оплачиваешь счёт.\n7. Мы выполняем работу и согласовываем получение.\n\nПринимаются только исправные DOCX. Перед отправкой проверь поля, размер страницы и разрывы страниц. Для тетради заранее настрой документ под её лист.',
  CANCEL: 'Текущее действие сброшено.',
  SERVICES:
    '<b>✨ Возможности</b>\n\nСервис анализирует DOCX, подготавливает рукописное оформление и поддерживает работу на отдельных листах или в тетради клиента. Итоговый состав и цена зависят от документа, выбранных материалов и действующего прайса.',
  PRICING: 'Опубликованных действующих тарифов пока нет.',
  NEW_ORDER:
    'Укажите желаемые дату и время в формате ДД.ММ.ГГГГ ЧЧ:ММ (Бишкек). Мы проверим загрузку производства; дата не считается гарантированной до подтверждения.',
  ORDER_URGENCY:
    'Выберите класс обработки. Дата считается подтверждённой только после проверки загрузки и создания ограниченного по времени резерва.',
  ORDER_MEDIA: 'Выберите вид носителя.',
  /** Short version of docs/client/word-guide.md. */
  WORD_GUIDE: [
    '<b>📝 Как оформить Word</b>',
    '',
    '<b>Пишется как в Word:</b> абзацы, пустые строки, разрывы страниц, отступы, интервалы, выравнивание, списки, стили, таблицы, формулы Word (Вставка → Уравнение), степени и индексы, оглавление.',
    '',
    '<b>Упрощается:</b>',
    '• шрифт — всегда выбранный почерк; жирный и курсив буквы не меняют;',
    '• «по ширине» — от левого края, табуляция — пробелами, маркеры списков — тире «—»;',
    '• картинки PNG/JPEG рисуются пером линиями, но текст на картинке остаётся печатным: формулы и подписи лучше набрать текстом.',
    '',
    '<b>Не попадёт на лист:</b> колонтитулы, сноски, фигуры и стрелки Word, колонки, картинки EMF/WMF/GIF (вставь их как PNG или JPEG).',
    '',
    '<b>Исправь до загрузки:</b> прими все исправления (Рецензирование), убери надписи и объекты Excel/MathType, сними пароль.',
    '',
    '<b>Не делай:</b> альбомную ориентацию на A4 и невидимые таблицы для вёрстки — все границы таблиц рисуются.',
    '',
    '<b>📄 Листы A4</b>',
    'Размер шрифта на листе задаёт высоту строки (клетка — 5 мм): 8 pt — 1 клетка, 11 pt — 1,5 клетки, 14 pt — 2 клетки, 21 pt — 3 клетки, 28 pt — 4 клетки. Почерк крупнее печати, поэтому страниц больше, чем в Word.',
    'Рекомендуем: книжная ориентация, поле слева 20–30 мм, остальные 15–20 мм, шрифт 12–14 pt, интервал 1,0–1,15.',
    '',
    '<b>📓 Тетрадь и A5</b>',
    'Размер шрифта и поля Word не важны: строка — 2 клетки (10 мм), строчные буквы — 1 клетка. Абзацы без интервала до и после (например, строки кода) идут подряд, с интервалом — через пол-клетки. Картинка, которой не хватает места внизу страницы, уменьшается до 70 %, а если и так не влезает — переходит на следующую.',
    '',
    'После загрузки бот сам пришлёт первую страницу выбранным почерком на выбранном листе — A4 или A5. Посмотреть ещё раз — кнопка «👁 Пример страницы».',
  ].join('\n'),
  ORDER_DOCUMENT:
    'Отправьте один файл DOCX размером не более установленного лимита.',
  ORDER_ANALYZING:
    'Файл принят и поставлен в безопасный анализ. Когда он закончится, пришлём предпросмотр первой страницы. Цена и оплата пока недоступны.',
  ORDER_CANCEL_CONFIRM:
    'В заказе есть файл. Подтвердите отмену и удаление временного файла.',
  ORDER_CANCELLED: 'Черновик заказа отменён.',
  ORDER_DATE_INVALID:
    'Не удалось прочитать дату. Используйте формат ДД.ММ.ГГГГ ЧЧ:ММ и будущую дату.',
  ORDER_A3_WARNING:
    'Обнаружен A3: возможны деформация или заломы. Подтвердите принятие риска для продолжения.',
  ADMIN:
    '<b>⚙️ Администрирование</b>\n\nВыберите раздел. Изменения каталога и прайса проверяются на сервере и записываются в журнал аудита.',
  ADMIN_DENIED: 'Недостаточно прав.',
  UNKNOWN: 'Действие не поддерживается. Используйте /help.',
  BLOCKED: 'Доступ временно ограничен.',
  RATE_LIMITED: 'Слишком много запросов. Попробуйте позже.',
  TEMPORARY_ERROR: 'Временная ошибка. Попробуйте позже.',
  STALE_SCREEN: 'Этот экран устарел. Откройте актуальное меню.',
  // Owner payment rules (approved-payment-rules.md, 15.11.2026). The texts
  // are shown verbatim on the details screen, the consent screen, the
  // rejection message and the rules section.
  PAYMENT_EXACT_AMOUNT_KGS: '⚠️ Переведите ровно {amount}.',
  PAYMENT_EXACT_AMOUNT_USDT:
    '⚠️ Переведите ровно {amountKgs} (для USDT — ровно {amountUsdt}).',
  PAYMENT_NO_REFUND:
    'При недоплате или переплате деньги не возвращаются.\nВозврат возможен только если мы не выполнили заказ или выполнили его не так, как вы заказывали.',
  PAYMENT_TERMS:
    '<b>📜 Правила оплаты и возвратов</b>\n\n1. Оплачивать нужно точную сумму из счёта. Недоплата и переплата не допускаются.\n2. При недоплате или переплате деньги не возвращаются. При недоплате платёж отклоняется, заказ остаётся неоплаченным — чтобы продолжить, нужно оплатить новый счёт на полную сумму.\n3. Возврат возможен только по вине сервиса: заказ не выполнен или выполнен не так, как было заказано. Решение о возврате принимает администратор после обращения в поддержку.\n4. Оплата подтверждается вручную: после перевода нажмите «✅ Я оплатил» и отправьте подтверждение (PDF-чек для карты; хеш транзакции и скриншот для USDT).',
  PAYMENT_TERMS_CONSENT:
    'Перед первой оплатой подтвердите, что ознакомились с правилами.',
  PAYMENT_AMOUNT_MISMATCH:
    'Сумма перевода не совпадает со счётом. По правилам оплаты недоплата и переплата не возвращаются. Чтобы продолжить, оплатите новый счёт на полную сумму',
  PAYMENT_METHOD_UNAVAILABLE: 'Этот способ оплаты сейчас недоступен',
  PAYMENT_NO_METHODS:
    'Сейчас оплатить заказ в боте нельзя. Напишите в поддержку — мы поможем завершить оплату.',
  PAYMENT_TRANSACTION_DUPLICATE: 'Эта транзакция уже отправлена на проверку',
  PAYMENT_TXID_INVALID:
    'Хеш транзакции должен состоять из 64 символов 0–9 и a–f (можно с префиксом 0x). Проверьте и отправьте ещё раз.',
  PRIVATE_CHAT_ONLY: 'Доступно только в личном чате',
  ADMIN_INPUT_EXPIRED:
    'Время ввода истекло (10 минут). Значение не сохранено — откройте «⚙️ Способы оплаты» заново.',
  PAYMENT_CONFIG_CHANGED: 'Настройки уже изменены, откройте экран заново',
} as const;
