export const BOT_CALLBACKS = {
  SERVICES: 'menu:services',
  PRICING: 'menu:pricing',
  NEW_ORDER: 'menu:new_order',
  HELP: 'menu:help',
  ADMIN_OPEN: 'admin:open',
  ADMIN_BACK: 'admin:back',
} as const;

export const BOT_MESSAGES = {
  START: 'Добро пожаловать! Выберите действие.',
  HELP: 'Доступные команды: /start — главное меню, /help — помощь, /cancel — сброс текущего действия.',
  CANCEL: 'Текущее действие сброшено.',
  SERVICES:
    'Сервис помогает подготовить рукописные работы. Создание заказов будет доступно позже.',
  PRICING: 'Тарифы появятся после утверждения и запуска модуля цен.',
  NEW_ORDER: 'Функция пока недоступна.',
  ADMIN: 'Вы вошли в административное меню. Разделы пока недоступны.',
  ADMIN_DENIED: 'Недостаточно прав.',
  UNKNOWN: 'Действие не поддерживается. Используйте /help.',
  BLOCKED: 'Доступ временно ограничен.',
  RATE_LIMITED: 'Слишком много запросов. Попробуйте позже.',
  TEMPORARY_ERROR: 'Временная ошибка. Попробуйте позже.',
} as const;
