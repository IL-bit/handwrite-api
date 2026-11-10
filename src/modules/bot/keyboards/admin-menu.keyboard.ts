import { BOT_CALLBACKS } from '../bot.constants.js';
import type { BotInlineKeyboard } from './main-menu.keyboard.js';

export function createAdminMenu(): BotInlineKeyboard {
  return {
    inline_keyboard: [
      [{ text: 'Прайс', callback_data: BOT_CALLBACKS.ADMIN_PRICING }],
      [{ text: 'Compiler', callback_data: BOT_CALLBACKS.ADMIN_COMPILER }],
      [{ text: 'Производство', callback_data: BOT_CALLBACKS.ADMIN_PRODUCTION }],
      [{ text: 'Архивы', callback_data: BOT_CALLBACKS.ADMIN_ARCHIVE }],
      [{ text: 'Выдача', callback_data: BOT_CALLBACKS.ADMIN_DELIVERY }],
      [{ text: 'Главное меню', callback_data: BOT_CALLBACKS.ADMIN_BACK }],
    ],
  };
}
