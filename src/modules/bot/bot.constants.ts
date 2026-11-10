export const BOT_CALLBACKS = {
  SERVICES: 'menu:services',
  PRICING: 'menu:pricing',
  NEW_ORDER: 'menu:new_order',
  HELP: 'menu:help',
  ADMIN_OPEN: 'admin:open',
  ADMIN_BACK: 'admin:back',
  ADMIN_PRICING: 'admin:pricing',
  ADMIN_COMPILER: 'admin:compiler',
  ADMIN_PRODUCTION: 'admin:production',
  ADMIN_ARCHIVE: 'admin:archive',
  ADMIN_DELIVERY: 'admin:delivery',
  ORDER_URGENCY_STANDARD: 'order:urgency:standard',
  ORDER_URGENCY_EXPRESS: 'order:urgency:express',
  ORDER_MEDIA_SHEETS: 'order:media:sheets',
  ORDER_MEDIA_NOTEBOOK: 'order:media:notebook',
  ORDER_STATUS: 'order:status',
  ORDER_A3_ACCEPT: 'order:a3:accept',
  ORDER_CANCEL_CONFIRM: 'order:cancel:confirm',
  ORDER_CANCEL_KEEP: 'order:cancel:keep',
} as const;

export const BOT_MESSAGES = {
  START: 'Добро пожаловать! Выберите действие.',
  HELP: 'Доступные команды: /start — главное меню, /help — помощь, /cancel — сброс текущего действия.',
  CANCEL: 'Текущее действие сброшено.',
  SERVICES:
    'Сервис помогает подготовить рукописные работы. Создание заказов будет доступно позже.',
  PRICING: 'Тарифы появятся после утверждения и запуска модуля цен.',
  NEW_ORDER:
    'Укажите желаемые дату и время в формате ДД.ММ.ГГГГ ЧЧ:ММ (Бишкек). Срок будет подтверждён позже.',
  ORDER_URGENCY:
    'Выберите обычную или срочную обработку. Возможность и доплата за срочность будут рассчитаны позже.',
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
    'Административное меню. Все изменения прайса требуют проверки и отдельного подтверждения публикации.',
  ADMIN_DENIED: 'Недостаточно прав.',
  UNKNOWN: 'Действие не поддерживается. Используйте /help.',
  BLOCKED: 'Доступ временно ограничен.',
  RATE_LIMITED: 'Слишком много запросов. Попробуйте позже.',
  TEMPORARY_ERROR: 'Временная ошибка. Попробуйте позже.',
} as const;
