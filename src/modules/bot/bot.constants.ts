export const BOT_CALLBACKS = {
  SERVICES: 'menu:services',
  PRICING: 'menu:pricing',
  NEW_ORDER: 'menu:new_order',
  MY_ORDERS: 'menu:orders',
  HELP: 'menu:help',
  HOME: 'menu:home',
  ADMIN_OPEN: 'admin:open',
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
  ORDER_STATUS: 'order:status',
  ORDER_A3_ACCEPT: 'order:a3:accept',
  ORDER_CANCEL_CONFIRM: 'order:cancel:confirm',
  ORDER_CANCEL_KEEP: 'order:cancel:keep',
  ORDER_CANCEL: 'order:cancel',
  ORDER_BACK_DEADLINE: 'order:back:deadline',
  ORDER_BACK_URGENCY: 'order:back:urgency',
  ORDER_BACK_MEDIA: 'order:back:media',
} as const;

export const BOT_MESSAGES = {
  START:
    '<b>✍️ HandWrite KGZ</b>\n\nПодготовим ваш DOCX для рукописного оформления на отдельных листах или в вашей тетради.\n\n<b>Как проходит заказ</b>\n1. Вы выбираете срок и носитель.\n2. Загружаете DOCX — система определяет объём.\n3. После настройки материалов появляется точная цена.\n4. Оплата и производство доступны только после подтверждения расчёта.\n\nНачните с оформления или сначала посмотрите действующие цены.',
  HELP: '<b>❓ Как всё работает</b>\n\n1. Укажите желаемый срок и срочность.\n2. Выберите отдельные листы или тетрадь клиента.\n3. Загрузите один DOCX в пределах установленного лимита.\n4. Бот проанализирует страницы и сообщит, какие настройки нужны для точного расчёта.\n\nЗагрузка файла создаёт черновик заказа. До подтверждения расчёта бот не предлагает оплату.',
  CANCEL: 'Текущее действие сброшено.',
  SERVICES:
    '<b>✨ Возможности</b>\n\nСервис анализирует DOCX, подготавливает рукописное оформление и поддерживает работу на отдельных листах или в тетради клиента. Итоговый состав и цена зависят от документа, выбранных материалов и действующего прайса.',
  PRICING: 'Опубликованных действующих тарифов пока нет.',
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
    '<b>⚙️ Администрирование</b>\n\nВыберите раздел. Изменения каталога и прайса проверяются на сервере и записываются в журнал аудита.',
  ADMIN_DENIED: 'Недостаточно прав.',
  UNKNOWN: 'Действие не поддерживается. Используйте /help.',
  BLOCKED: 'Доступ временно ограничен.',
  RATE_LIMITED: 'Слишком много запросов. Попробуйте позже.',
  TEMPORARY_ERROR: 'Временная ошибка. Попробуйте позже.',
  STALE_SCREEN: 'Этот экран устарел. Откройте актуальное меню.',
} as const;
