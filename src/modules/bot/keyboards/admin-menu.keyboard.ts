import { BOT_CALLBACKS } from '../bot.constants.js';
import type { BotInlineKeyboard } from './main-menu.keyboard.js';

export function createAdminMenu(): BotInlineKeyboard {
  return {
    inline_keyboard: [
      [
        {
          text: '💳 Тарифы и прайс',
          callback_data: BOT_CALLBACKS.ADMIN_PRICING,
        },
      ],
      [{ text: '🧰 Каталог', callback_data: BOT_CALLBACKS.ADMIN_CATALOG }],
      [{ text: '📦 Заказы', callback_data: BOT_CALLBACKS.ADMIN_ORDERS }],
      [{ text: '✍️ Компиляция', callback_data: BOT_CALLBACKS.ADMIN_COMPILER }],
      [
        {
          text: '🖨 Производство',
          callback_data: BOT_CALLBACKS.ADMIN_PRODUCTION,
        },
      ],
      [{ text: '🗄 Архивы', callback_data: BOT_CALLBACKS.ADMIN_ARCHIVE }],
      [{ text: '🤝 Выдача', callback_data: BOT_CALLBACKS.ADMIN_DELIVERY }],
      [
        {
          text: '📊 Состояние системы',
          callback_data: BOT_CALLBACKS.ADMIN_SYSTEM,
        },
      ],
      [{ text: '🏠 Клиентское меню', callback_data: BOT_CALLBACKS.ADMIN_BACK }],
    ],
  };
}
