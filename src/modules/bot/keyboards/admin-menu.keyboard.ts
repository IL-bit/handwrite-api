import { BOT_CALLBACKS } from '../bot.constants.js';
import type { BotInlineKeyboard } from './main-menu.keyboard.js';

export function createAdminMenu(): BotInlineKeyboard {
  return {
    inline_keyboard: [
      [{ text: '📦 Заказы', callback_data: BOT_CALLBACKS.ADMIN_ORDERS }],
      [{ text: '💳 Оплаты', callback_data: BOT_CALLBACKS.ADMIN_PAYMENTS }],
      [
        {
          text: '⚙️ Способы оплаты',
          callback_data: BOT_CALLBACKS.ADMIN_PAYCFG,
        },
      ],
      [
        {
          text: '💳 Тарифы и прайс',
          callback_data: BOT_CALLBACKS.ADMIN_PRICING,
        },
      ],
      [{ text: '🧰 Каталог', callback_data: BOT_CALLBACKS.ADMIN_CATALOG }],
      [
        {
          text: '🩺 Проверить готовность каталога',
          callback_data: BOT_CALLBACKS.ADMIN_CATALOG_READINESS,
        },
      ],
      [
        {
          text: '🏭 Производство',
          callback_data: BOT_CALLBACKS.ADMIN_PRODUCTION,
        },
      ],
      [
        {
          text: '🖨 Профиль плоттера',
          callback_data: BOT_CALLBACKS.ADMIN_PLOTTER,
        },
      ],
      [{ text: '🗄 Архивы', callback_data: BOT_CALLBACKS.ADMIN_ARCHIVE }],
      [{ text: '🤝 Выдача', callback_data: BOT_CALLBACKS.ADMIN_DELIVERY }],
      [{ text: '💬 Поддержка', callback_data: BOT_CALLBACKS.ADMIN_SUPPORT }],
      [
        {
          text: '📊 Состояние системы',
          callback_data: BOT_CALLBACKS.ADMIN_SYSTEM,
        },
      ],
      [
        {
          text: '🧹 Удалить мои заказы',
          callback_data: BOT_CALLBACKS.ADMIN_PURGE_OWN_ORDERS,
        },
      ],
      [{ text: '🏠 Клиентское меню', callback_data: BOT_CALLBACKS.ADMIN_BACK }],
    ],
  };
}
