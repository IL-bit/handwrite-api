export const BOT_CALLBACKS = {
  SERVICES: 'menu:services',
  PRICING: 'menu:pricing',
  NEW_ORDER: 'menu:new_order',
  MY_ORDERS: 'menu:orders',
  MY_HANDWRITINGS: 'menu:handwritings',
  HELP: 'menu:help',
  FAQ: 'menu:faq',
  SUPPORT: 'menu:support',
  HOME: 'menu:home',
  ADMIN_OPEN: 'admin:open',
  ADMIN_PAYMENTS: 'admin:payments',
  ADMIN_BACK: 'admin:back',
  ADMIN_PRICING: 'admin:pricing',
  ADMIN_CATALOG: 'admin:catalog',
  ADMIN_ORDERS: 'admin:orders',
  ADMIN_COMPILER: 'admin:compiler',
  ADMIN_PRODUCTION: 'admin:production',
  ADMIN_ARCHIVE: 'admin:archive',
  ADMIN_DELIVERY: 'admin:delivery',
  ADMIN_SYSTEM: 'admin:system',
  ADMIN_TARIFFS: 'admin:tariffs',
  ADMIN_TARIFF_CREATE: 'admin:tariff:new',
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
  ORDER_A3_ACCEPT: 'order:a3:accept',
  ORDER_REPLACE_DOCUMENT: 'order:document:replace',
  ORDER_CANCEL_CONFIRM: 'order:cancel:confirm',
  ORDER_CANCEL_KEEP: 'order:cancel:keep',
  ORDER_CANCEL: 'order:cancel',
  ORDER_BACK_DEADLINE: 'order:back:deadline',
  ORDER_BACK_URGENCY: 'order:back:urgency',
  ORDER_BACK_MEDIA: 'order:back:media',
} as const;

export const BOT_MESSAGES = {
  START:
    '<b>👋 Привет! Это HANDWRITE_KGZ</b>\n\nНадоело тратить часы на переписывание конспектов?\n\nМы перенесём твои документы на бумагу рукописным способом с помощью плоттера.\n\n📚 Конспекты и лекции\n✏️ Зарисовки и схемы\n📐 Чертежи и обозначения\n\nВыбирай формат, загружай DOCX и оформляй заказ прямо здесь.',
  HELP: '<b>📖 Как это работает</b>\n\n1. Выбираешь доступный тариф.\n2. Указываешь желаемый срок.\n3. Загружаешь один DOCX.\n4. Выбираешь почерк, ручки и носитель.\n5. Получаешь подробный расчёт.\n6. Подтверждаешь заказ и оплачиваешь счёт.\n7. Мы выполняем работу и согласовываем получение.\n\nПринимаются только исправные DOCX. Перед отправкой проверь поля, размер страницы и разрывы страниц. Для тетради заранее настрой документ под её лист.',
  CANCEL: 'Текущее действие сброшено.',
  SERVICES:
    '<b>✨ Возможности</b>\n\nСервис анализирует DOCX, подготавливает рукописное оформление и поддерживает работу на отдельных листах или в тетради клиента. Итоговый состав и цена зависят от документа, выбранных материалов и действующего прайса.',
  PRICING: 'Опубликованных действующих тарифов пока нет.',
  NEW_ORDER:
    'Укажите желаемые дату и время в формате ДД.ММ.ГГГГ ЧЧ:ММ (Бишкек). Мы проверим загрузку производства; дата не считается гарантированной до подтверждения.',
  ORDER_URGENCY:
    'Сейчас доступен обычный срок. Срочный заказ появится только после подключения проверки загрузки производства — бот не обещает неподтверждённую дату.',
  ORDER_MEDIA: 'Выберите вид носителя.',
  ORDER_DOCUMENT:
    'Отправьте один файл DOCX размером не более установленного лимита.',
  ORDER_ANALYZING:
    'Файл принят и поставлен в безопасный анализ. Цена и оплата пока недоступны.',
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
} as const;
